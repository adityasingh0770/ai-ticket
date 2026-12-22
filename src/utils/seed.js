/**
 * Demo data for local exploration. Because the store is in-memory, seeding has
 * to happen inside the server process: start it with SEED_DEMO=1 (or
 * `npm run demo`) and these accounts and tickets exist on boot.
 *
 * Demo credentials (local use only; every account uses the same password):
 *   admin@demo.local / moderator1@demo.local / moderator2@demo.local /
 *   moderator3@demo.local / user@demo.local  ->  password: demo-password
 */
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { ROLES } = require('../config/roles');
const { runTriagePipeline } = require('../services/triagePipeline');

const DEMO_PASSWORD = 'demo-password';

const MODERATORS = [
  { name: 'Priya (Billing)', email: 'moderator1@demo.local', skills: ['billing', 'refunds', 'payments'] },
  { name: 'Arjun (Auth & Security)', email: 'moderator2@demo.local', skills: ['auth', 'security', 'sso'] },
  { name: 'Meera (Platform)', email: 'moderator3@demo.local', skills: ['infra', 'api', 'frontend'] },
];

const TICKETS = [
  { subject: 'Double charged on my invoice', description: 'I was billed twice for my March invoice and need a refund.' },
  { subject: 'Cannot login after password reset', description: 'The reset link worked but login still fails with an auth error.' },
  { subject: 'Dashboard is down', description: 'Getting a 500 error and the whole dashboard has an outage since this morning.' },
  { subject: 'How do I export my data?', description: 'Question: is there a way to download my reports as CSV?' },
];

async function seedDemo() {
  if (db.findUserByEmail('admin@demo.local')) return; // already seeded
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  db.createUser({ name: 'Ada Admin', email: 'admin@demo.local', passwordHash, role: ROLES.ADMIN });
  for (const m of MODERATORS) {
    const user = db.createUser({ name: m.name, email: m.email, passwordHash, role: ROLES.MODERATOR });
    db.upsertModeratorProfile(user.id, { skills: m.skills, maxLoad: 5 });
  }
  const requester = db.createUser({ name: 'Uma User', email: 'user@demo.local', passwordHash, role: ROLES.USER });

  const step = { run: (_name, fn) => fn() };
  for (const t of TICKETS) {
    const ticket = db.createTicket({ ...t, requesterId: requester.id, requesterEmail: requester.email });
    await runTriagePipeline(ticket.id, step);
  }

  console.log(`[seed] Demo data loaded: 1 admin, ${MODERATORS.length} moderators, 1 user, ${TICKETS.length} triaged tickets.`);
  console.log(`[seed] Log in as admin@demo.local / user@demo.local with password "${DEMO_PASSWORD}".`);
}

module.exports = { seedDemo, DEMO_PASSWORD };
