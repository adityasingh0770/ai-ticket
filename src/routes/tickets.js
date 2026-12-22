const express = require('express');
const db = require('../config/db');
const { ROLES } = require('../config/roles');
const { authenticate, requireRole, requireOwnerOrRole } = require('../middleware/auth');
const { inngest } = require('../inngest/client');
const { runInline } = require('../services/triagePipeline');

// Statuses that count toward a moderator's active load.
const ACTIVE_STATUSES = new Set(['assigned', 'in_progress']);
const MAX_SUBJECT = 200;
const MAX_TEXT = 5000;

/**
 * Starts triage for a new ticket. TRIAGE_MODE=inline runs it in-process;
 * otherwise the ticket/created event goes to Inngest, and if Inngest is not
 * reachable the pipeline falls back to running inline so tickets never get
 * stuck in "open".
 */
async function dispatchTriage(ticketId) {
  const runLocally = () =>
    setImmediate(() =>
      runInline(ticketId).catch((err) => console.error(`[triage] inline pipeline failed for ${ticketId}:`, err))
    );

  if (process.env.TRIAGE_MODE === 'inline') {
    runLocally();
    return 'inline';
  }
  try {
    await inngest.send({ name: 'ticket/created', data: { ticketId } });
    return 'inngest';
  } catch (err) {
    console.warn(`[tickets] Inngest unreachable (${err.message}); running triage inline for ${ticketId}.`);
    runLocally();
    return 'inline-fallback';
  }
}

function canView(ticket, user) {
  return (
    ticket.requesterId === user.id ||
    ticket.assignedTo === user.id ||
    user.role === ROLES.ADMIN ||
    user.role === ROLES.MODERATOR
  );
}

const router = express.Router();
router.use(authenticate);

/**
 * POST /api/tickets — any authenticated user.
 * Inserts the ticket, responds immediately (201), then fires the
 * "ticket/created" event so Inngest runs AI triage + moderator assignment
 * asynchronously — the requester never waits on the Gemini round-trip.
 * body: { subject, description }
 */
router.post('/', async (req, res) => {
  const { subject, description } = req.body || {};
  if (typeof subject !== 'string' || typeof description !== 'string' || !subject.trim() || !description.trim()) {
    return res.status(400).json({ error: 'subject and description are required' });
  }
  if (subject.length > MAX_SUBJECT || description.length > MAX_TEXT) {
    return res.status(400).json({ error: `subject must be <= ${MAX_SUBJECT} chars and description <= ${MAX_TEXT}` });
  }

  const ticket = db.createTicket({
    subject: subject.trim(),
    description: description.trim(),
    requesterId: req.user.id,
    requesterEmail: req.user.email,
  });

  // AI triage + assignment run asynchronously; the caller never waits on Gemini.
  const triageMode = await dispatchTriage(ticket.id);
  return res.status(201).json({ ticket, triageMode });
});

/**
 * GET /api/tickets — list tickets.
 * - users: only see their own tickets
 * - moderators: see tickets assigned to them (or all, via ?scope=all if they pass the role check on that query)
 * - admins: see everything, with optional filters
 * query: status, priority, assignedTo, scope=mine|assigned|all
 */
router.get('/', (req, res) => {
  const { status, priority } = req.query;
  const filters = { status, priority };

  if (req.user.role === ROLES.USER) {
    filters.requesterId = req.user.id;
  } else if (req.user.role === ROLES.MODERATOR && req.query.scope !== 'all') {
    filters.assignedTo = req.user.id;
  }
  // admins (or moderators explicitly requesting scope=all) get unrestricted results

  const tickets = db.listTickets(filters);
  return res.json({ tickets, count: tickets.length });
});

/** GET /api/tickets/:id — requester, moderators (who can list all via scope=all), or admin. */
router.get('/:id', (req, res) => {
  const ticket = db.getTicket(req.params.id);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
  if (!canView(ticket, req.user)) {
    return res.status(403).json({ error: 'Insufficient permissions for this action' });
  }
  return res.json({ ticket });
});

/**
 * POST /api/tickets/:id/comments — requester, moderators, or admin.
 * body: { body }
 */
router.post('/:id/comments', (req, res) => {
  const ticket = db.getTicket(req.params.id);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
  if (!canView(ticket, req.user)) {
    return res.status(403).json({ error: 'Insufficient permissions for this action' });
  }
  const { body } = req.body || {};
  if (typeof body !== 'string' || !body.trim() || body.length > MAX_TEXT) {
    return res.status(400).json({ error: `body is required (max ${MAX_TEXT} chars)` });
  }
  const comment = db.addComment(ticket.id, {
    authorId: req.user.id,
    authorName: req.user.name,
    authorRole: req.user.role,
    body: body.trim(),
  });
  return res.status(201).json({ comment });
});

/**
 * PATCH /api/tickets/:id/status — assigned moderator or admin only.
 * body: { status: "in_progress" | "resolved" | "closed" }
 */
router.patch(
  '/:id/status',
  requireOwnerOrRole((req) => db.getTicket(req.params.id)?.assignedTo, ROLES.ADMIN),
  (req, res) => {
    const ALLOWED = ['in_progress', 'resolved', 'closed'];
    const { status } = req.body || {};
    if (!ALLOWED.includes(status)) {
      return res.status(400).json({ error: `status must be one of: ${ALLOWED.join(', ')}` });
    }
    const ticket = db.getTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });

    // Adjust load only when the ticket actually enters or leaves an active
    // state, so resolved -> closed (or repeated updates) can't double-count.
    const wasActive = ACTIVE_STATUSES.has(ticket.status);
    const isActive = ACTIVE_STATUSES.has(status);
    const updated = db.updateTicket(ticket.id, { status });
    if (updated.assignedTo && wasActive !== isActive) {
      db.incrementModeratorLoad(updated.assignedTo, isActive ? 1 : -1);
    }
    return res.json({ ticket: updated });
  }
);

/**
 * PATCH /api/tickets/:id/reassign — admin only: manually override the
 * AI/regex assignment (e.g. a moderator is on leave).
 * body: { moderatorId }
 */
router.patch('/:id/reassign', requireRole(ROLES.ADMIN), (req, res) => {
  const { moderatorId } = req.body || {};
  const ticket = db.getTicket(req.params.id);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });

  const moderator = db.findUserById(moderatorId);
  if (!moderator || moderator.role === ROLES.USER) {
    return res.status(400).json({ error: 'moderatorId must reference a moderator or admin account' });
  }

  if (ticket.assignedTo && ACTIVE_STATUSES.has(ticket.status)) db.incrementModeratorLoad(ticket.assignedTo, -1);
  db.incrementModeratorLoad(moderatorId, 1);
  const updated = db.updateTicket(ticket.id, { assignedTo: moderatorId, status: 'assigned' });
  return res.json({ ticket: updated });
});

module.exports = router;
