const express = require('express');
const db = require('../config/db');
const { ROLES } = require('../config/roles');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

/** GET /api/users — admin only: list all accounts. */
router.get('/', requireRole(ROLES.ADMIN), (req, res) => {
  const users = db.listUsers().map(({ passwordHash, ...safe }) => safe);
  return res.json({ users });
});

/**
 * PATCH /api/users/:id/role — admin only: promote/demote a user across the
 * 3 permission tiers (user -> moderator -> admin).
 * body: { role: "user" | "moderator" | "admin" }
 */
router.patch('/:id/role', requireRole(ROLES.ADMIN), (req, res) => {
  const { role } = req.body || {};
  if (!Object.values(ROLES).includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${Object.values(ROLES).join(', ')}` });
  }
  const user = db.findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  user.role = role;
  // A demoted account must stop receiving auto-assigned tickets.
  if (role === ROLES.USER) db.removeModeratorProfile(user.id);
  return res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

/**
 * PUT /api/users/:id/skills — admin only: set a moderator's skill profile,
 * used by the regex-based assignment engine to route tickets to them.
 * body: { skills: string[], maxLoad?: number }
 */
router.put('/:id/skills', requireRole(ROLES.ADMIN), (req, res) => {
  const { skills, maxLoad } = req.body || {};
  const user = db.findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.role === ROLES.USER) {
    return res.status(400).json({ error: 'Only moderators or admins can hold a skill profile' });
  }
  if (!Array.isArray(skills) || !skills.every((s) => typeof s === 'string')) {
    return res.status(400).json({ error: 'skills must be an array of strings' });
  }

  if (maxLoad !== undefined && (!Number.isInteger(maxLoad) || maxLoad < 1)) {
    return res.status(400).json({ error: 'maxLoad must be a positive integer' });
  }
  const profile = db.upsertModeratorProfile(user.id, { skills, maxLoad: maxLoad || 5 });
  return res.json({ profile });
});

/** GET /api/users/moderators — admin/moderator: list moderator skill profiles + load. */
router.get('/moderators/all', requireRole(ROLES.MODERATOR), (req, res) => {
  const profiles = db.listModeratorProfiles();
  return res.json({ moderators: profiles });
});

module.exports = router;
