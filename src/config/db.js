/**
 * Lightweight in-memory data store.
 *
 * This keeps the project runnable with zero external services (no Postgres/Mongo
 * required) so it can be booted with a single `npm install && npm run dev`.
 * Swap this module for a real database adapter (Prisma, Mongoose, etc.) in
 * production — every other module only talks to the methods exposed here.
 */

const { nanoid } = require('nanoid');

const users = new Map(); // id -> user
const tickets = new Map(); // id -> ticket
const moderators = new Map(); // id -> moderator profile (skills, load)

const db = {
  // ---- Users ----
  createUser(user) {
    const id = nanoid();
    const record = { id, createdAt: new Date().toISOString(), ...user };
    users.set(id, record);
    return record;
  },
  findUserByEmail(email) {
    return [...users.values()].find((u) => u.email.toLowerCase() === email.toLowerCase());
  },
  findUserById(id) {
    return users.get(id) || null;
  },
  listUsers() {
    return [...users.values()];
  },

  // ---- Moderators (skill profiles used for assignment) ----
  upsertModeratorProfile(userId, { skills = [], maxLoad = 5 } = {}) {
    const existing = moderators.get(userId) || { userId, skills: [], maxLoad, activeTickets: 0 };
    const merged = { ...existing, skills, maxLoad, userId };
    moderators.set(userId, merged);
    return merged;
  },
  listModeratorProfiles() {
    return [...moderators.values()];
  },
  removeModeratorProfile(userId) {
    return moderators.delete(userId);
  },
  incrementModeratorLoad(userId, delta = 1) {
    const m = moderators.get(userId);
    if (!m) return null;
    m.activeTickets = Math.max(0, (m.activeTickets || 0) + delta);
    moderators.set(userId, m);
    return m;
  },

  // ---- Tickets ----
  createTicket(ticket) {
    const id = nanoid();
    const now = new Date().toISOString();
    const record = {
      id,
      status: 'open', // open -> triaging -> assigned -> in_progress -> resolved -> closed
      priority: null, // set by AI triage: low | medium | high | urgent
      category: null,
      tags: [],
      assignedTo: null,
      triage: null, // raw AI triage result for auditability
      comments: [],
      createdAt: now,
      updatedAt: now,
      ...ticket,
    };
    tickets.set(id, record);
    return record;
  },
  getTicket(id) {
    return tickets.get(id) || null;
  },
  updateTicket(id, patch) {
    const existing = tickets.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    tickets.set(id, updated);
    return updated;
  },
  listTickets({ status, priority, assignedTo, requesterId } = {}) {
    let all = [...tickets.values()];
    if (status) all = all.filter((t) => t.status === status);
    if (priority) all = all.filter((t) => t.priority === priority);
    if (assignedTo) all = all.filter((t) => t.assignedTo === assignedTo);
    if (requesterId) all = all.filter((t) => t.requesterId === requesterId);
    return all.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },
  deleteTicket(id) {
    return tickets.delete(id);
  },
  addComment(ticketId, comment) {
    const ticket = tickets.get(ticketId);
    if (!ticket) return null;
    const record = { id: nanoid(), createdAt: new Date().toISOString(), ...comment };
    tickets.set(ticketId, { ...ticket, comments: [...(ticket.comments || []), record], updatedAt: record.createdAt });
    return record;
  },

  /** Clears all data (used by tests). */
  reset() {
    users.clear();
    tickets.clear();
    moderators.clear();
  },
};

module.exports = db;
