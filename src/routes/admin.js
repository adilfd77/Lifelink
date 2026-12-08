const express = require('express');
const { ApiError } = require('../errors');
const { requireUser, wrap } = require('../middleware/auth');
const { db } = require('../config/firebase');
const users = require('../services/users');
const { notify } = require('../services/notify');

/** Everything under /api/admin is for administrators only. */
module.exports = function adminRouter() {
  const r = express.Router();
  r.use(requireUser('admin'));

  // System status card in the admin dashboard.
  r.get('/system', wrap(async (_req, res) => {
    res.json({
      server: {
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
        node: process.version,
      },
      services: {
        email: Boolean(process.env.SMTP_USER && process.env.SMTP_PASS) || Boolean(process.env.BREVO_API_KEY),
        ai: Boolean(process.env.GEMINI_API_KEY),
      },
    });
  }));

  // Enable / disable an account.
  r.patch('/users/:id', wrap(async (req, res) => {
    const id = req.params.id;
    if (typeof req.body?.isActive !== 'boolean') throw new ApiError(400, 'isActive must be true or false.', 'validation');
    if (id === req.auth.uid) throw new ApiError(400, 'You cannot disable your own admin account.', 'validation');
    const target = await users.getUser(id);
    if (!target) throw new ApiError(404, 'User not found.', 'not-found');
    if (target.userType === 'admin') throw new ApiError(403, 'Admin accounts cannot be changed here.', 'forbidden');
    await db().collection('users').doc(id).update({ isActive: req.body.isActive, updatedAt: new Date().toISOString() });
    res.json({ id, isActive: req.body.isActive });
  }));

  // Delete a user and everything that belongs to them.
  r.delete('/users/:id', wrap(async (req, res) => {
    const id = req.params.id;
    if (id === req.auth.uid) throw new ApiError(400, 'You cannot delete your own admin account.', 'validation');
    const target = await users.getUser(id);
    if (!target) throw new ApiError(404, 'User not found.', 'not-found');
    if (target.userType === 'admin') throw new ApiError(403, 'Admin accounts cannot be deleted here.', 'forbidden');
    await users.deleteUserEverywhere(id);
    res.json({ id, deleted: true });
  }));

  // Cancel any blood request.
  r.post('/requests/:id/cancel', wrap(async (req, res) => {
    const ref = db().collection('blood_requests').doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) throw new ApiError(404, 'Request not found.', 'not-found');
    const cur = snap.data();
    if (['fulfilled', 'cancelled'].includes(cur.status)) {
      throw new ApiError(409, `This request is already ${cur.status}.`, 'closed');
    }
    await ref.update({ status: 'cancelled', cancelledAt: new Date().toISOString(), cancelledBy: 'admin' });
    await notify(cur.patientId, 'Request cancelled', 'An administrator cancelled your blood request.', { type: 'request', refId: ref.id });
    res.json({ id: ref.id, status: 'cancelled' });
  }));

  return r;
};
