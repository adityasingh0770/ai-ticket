process.env.TRIAGE_MODE = 'inline';
process.env.JWT_SECRET = 'test-secret';
delete process.env.GEMINI_API_KEY;

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const app = require('../src/server');
const db = require('../src/config/db');
const { seedDemo, DEMO_PASSWORD } = require('../src/utils/seed');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function register(name, email) {
  const res = await request(app).post('/api/auth/register').send({ name, email, password: 'password123' });
  assert.equal(res.status, 201);
  return res.body;
}

async function waitForStatus(token, id, predicate) {
  for (let i = 0; i < 50; i++) {
    const res = await request(app).get(`/api/tickets/${id}`).set('Authorization', `Bearer ${token}`);
    if (predicate(res.body.ticket)) return res.body.ticket;
    await wait(20);
  }
  throw new Error('ticket never reached expected state');
}

beforeEach(() => db.reset());

test('first account is admin, later accounts are users; auth is required', async () => {
  const admin = await register('Ada', 'ada@example.com');
  const user = await register('Uma', 'uma@example.com');
  assert.equal(admin.user.role, 'admin');
  assert.equal(user.user.role, 'user');

  assert.equal((await request(app).get('/api/tickets')).status, 401);
  assert.equal((await request(app).get('/api/users').set('Authorization', `Bearer ${user.token}`)).status, 403);
  assert.equal((await request(app).get('/api/users').set('Authorization', `Bearer ${admin.token}`)).status, 200);
});

test('ticket is triaged and routed to the skill-matched moderator', async () => {
  const admin = await register('Ada', 'ada@example.com');
  const mod = await register('Mo', 'mo@example.com');
  const user = await register('Uma', 'uma@example.com');
  const auth = { Authorization: `Bearer ${admin.token}` };
  await request(app).patch(`/api/users/${mod.user.id}/role`).set(auth).send({ role: 'moderator' }).expect(200);
  await request(app).put(`/api/users/${mod.user.id}/skills`).set(auth).send({ skills: ['billing', 'refunds'], maxLoad: 5 }).expect(200);

  const created = await request(app)
    .post('/api/tickets')
    .set('Authorization', `Bearer ${user.token}`)
    .send({ subject: 'Double charged on my invoice', description: 'Billed twice, need a refund.' });
  assert.equal(created.status, 201);
  assert.equal(created.body.triageMode, 'inline');

  const ticket = await waitForStatus(user.token, created.body.ticket.id, (t) => t.status === 'assigned');
  assert.equal(ticket.assignedTo, mod.user.id);
  assert.equal(ticket.category, 'billing');
  assert.equal(ticket.priority, 'high');
  assert.equal(ticket.triage.source, 'heuristic-fallback');
});

test('moderator load is decremented once across resolved -> closed', async () => {
  const admin = await register('Ada', 'ada@example.com');
  const mod = await register('Mo', 'mo@example.com');
  const auth = { Authorization: `Bearer ${admin.token}` };
  await request(app).patch(`/api/users/${mod.user.id}/role`).set(auth).send({ role: 'moderator' });
  await request(app).put(`/api/users/${mod.user.id}/skills`).set(auth).send({ skills: ['billing'] });

  const created = await request(app).post('/api/tickets').set(auth).send({ subject: 'Refund', description: 'invoice refund please' });
  const id = created.body.ticket.id;
  await waitForStatus(admin.token, id, (t) => t.status === 'assigned');
  const load = () => db.listModeratorProfiles().find((m) => m.userId === mod.user.id).activeTickets;
  assert.equal(load(), 1);

  const modAuth = { Authorization: `Bearer ${mod.token}` };
  await request(app).patch(`/api/tickets/${id}/status`).set(modAuth).send({ status: 'in_progress' }).expect(200);
  assert.equal(load(), 1);
  await request(app).patch(`/api/tickets/${id}/status`).set(modAuth).send({ status: 'resolved' }).expect(200);
  assert.equal(load(), 0);
  await request(app).patch(`/api/tickets/${id}/status`).set(modAuth).send({ status: 'closed' }).expect(200);
  assert.equal(load(), 0, 'closing a resolved ticket must not decrement again');
});

test('unmatched ticket goes to the unassigned queue; demoted moderators stop receiving tickets', async () => {
  const admin = await register('Ada', 'ada@example.com');
  const mod = await register('Mo', 'mo@example.com');
  const auth = { Authorization: `Bearer ${admin.token}` };
  await request(app).patch(`/api/users/${mod.user.id}/role`).set(auth).send({ role: 'moderator' });
  await request(app).put(`/api/users/${mod.user.id}/skills`).set(auth).send({ skills: ['billing'] });
  await request(app).patch(`/api/users/${mod.user.id}/role`).set(auth).send({ role: 'user' }).expect(200);

  const created = await request(app).post('/api/tickets').set(auth).send({ subject: 'Refund', description: 'invoice refund' });
  const ticket = await waitForStatus(admin.token, created.body.ticket.id, (t) => t.status === 'unassigned');
  assert.equal(ticket.assignedTo, null);
});

test('users only see their own tickets and can comment on them', async () => {
  await register('Ada', 'ada@example.com');
  const a = await register('A', 'a@example.com');
  const b = await register('B', 'b@example.com');
  const created = await request(app).post('/api/tickets').set('Authorization', `Bearer ${a.token}`).send({ subject: 'Hi', description: 'question' });
  const id = created.body.ticket.id;

  assert.equal((await request(app).get(`/api/tickets/${id}`).set('Authorization', `Bearer ${b.token}`)).status, 403);
  const listB = await request(app).get('/api/tickets').set('Authorization', `Bearer ${b.token}`);
  assert.equal(listB.body.count, 0);

  const c = await request(app).post(`/api/tickets/${id}/comments`).set('Authorization', `Bearer ${a.token}`).send({ body: 'Any update?' });
  assert.equal(c.status, 201);
  assert.equal((await request(app).post(`/api/tickets/${id}/comments`).set('Authorization', `Bearer ${b.token}`).send({ body: 'x' })).status, 403);
  const t = await waitForStatus(a.token, id, (tk) => tk.comments.length === 1);
  assert.equal(t.comments[0].body, 'Any update?');
});

test('input validation rejects bad payloads', async () => {
  const admin = await register('Ada', 'ada@example.com');
  const auth = { Authorization: `Bearer ${admin.token}` };
  assert.equal((await request(app).post('/api/tickets').set(auth).send({ subject: '  ', description: 'x' })).status, 400);
  assert.equal((await request(app).post('/api/tickets').set(auth).send({ subject: 'x'.repeat(201), description: 'x' })).status, 400);
  assert.equal((await request(app).post('/api/auth/register').send({ name: 'a', email: 'b@c.d', password: 'short' })).status, 400);
});

test('demo seed creates accounts and triaged tickets', async () => {
  await seedDemo();
  const login = await request(app).post('/api/auth/login').send({ email: 'admin@demo.local', password: DEMO_PASSWORD });
  assert.equal(login.status, 200);
  const list = await request(app).get('/api/tickets').set('Authorization', `Bearer ${login.body.token}`);
  assert.equal(list.body.count, 4);
  const statuses = list.body.tickets.map((t) => t.status);
  assert.ok(statuses.every((s) => s === 'assigned' || s === 'unassigned'));
  assert.ok(statuses.filter((s) => s === 'assigned').length >= 3);
});

test('heuristic classifier matches whole words only', () => {
  const { heuristicFallback } = require('../src/services/aiTriage');
  const q = heuristicFallback('How do I export my data?', 'Is there a way to download my reports as CSV?');
  assert.equal(q.priority, 'low');
  assert.deepEqual(q.requiredSkills, ['general']);
  assert.equal(heuristicFallback('Dashboard is down', 'outage').priority, 'urgent');
  assert.equal(heuristicFallback('Double charged', 'need a refund').category, 'billing');
});
