const db = require('../config/db');
const { triageTicket } = require('./aiTriage');
const { findBestModerator } = require('./moderatorAssignment');

/**
 * The triage + assignment pipeline, written once against a minimal `step`
 * interface ({ run(name, fn) }). Inngest passes its own durable `step`
 * object (each step retried and memoized independently); inline mode passes
 * `inlineStep`, which simply runs each step in order.
 */
async function runTriagePipeline(ticketId, step) {
  await step.run('mark-triaging', async () => {
    db.updateTicket(ticketId, { status: 'triaging' });
  });

  const triage = await step.run('ai-classify', async () => {
    const ticket = db.getTicket(ticketId);
    if (!ticket) throw new Error(`Ticket ${ticketId} not found`);
    return triageTicket({ subject: ticket.subject, description: ticket.description });
  });

  await step.run('persist-triage', async () => {
    db.updateTicket(ticketId, {
      priority: triage.priority,
      category: triage.category,
      tags: triage.tags,
      requiredSkills: triage.requiredSkills,
      triage,
      status: 'assigning',
    });
  });

  const assignment = await step.run('assign-moderator', async () => {
    const ticket = db.getTicket(ticketId);
    const moderator = findBestModerator(ticket);
    if (moderator) {
      db.updateTicket(ticketId, { assignedTo: moderator.userId, status: 'assigned' });
      db.incrementModeratorLoad(moderator.userId, 1);
      return { assigned: true, moderatorId: moderator.userId };
    }
    // No skill match / everyone at capacity: leave it in the unassigned queue.
    db.updateTicket(ticketId, { status: 'unassigned' });
    return { assigned: false };
  });

  return { ticketId, triage, assignment };
}

const inlineStep = { run: (_name, fn) => fn() };

/** Logs the outcome; the Inngest equivalent is the notify-on-ticket-triaged function. */
function logTriaged({ ticketId, triage, assignment }) {
  const ticket = db.getTicket(ticketId);
  const who = assignment.assigned ? `assigned to moderator ${assignment.moderatorId}` : 'NO moderator match, needs manual triage';
  console.log(`[notify] Ticket ${ticketId} ("${ticket?.subject}") — priority ${triage.priority} — ${who}`);
}

/** Runs the pipeline in-process (used when Inngest is disabled or unreachable). */
async function runInline(ticketId) {
  const result = await runTriagePipeline(ticketId, inlineStep);
  logTriaged(result);
  return result;
}

module.exports = { runTriagePipeline, runInline, logTriaged };
