const express = require('express');
const { ApiError } = require('../errors');
const { requireUser, wrap } = require('../middleware/auth');
const users = require('../services/users');
const { notify } = require('../services/notify');
const { db, auth } = require('../config/firebase');

/**
 * Administrator tools. EVERY route here needs a signed-in, verified user whose
 * profile has userType "admin" (admins are created only with `npm run create-admin`).
 */
module.exports = function adminRouter() {
  const r = express.Router();
  r.use(requireUser('admin'));

  const count = async (query) => (await query.count().get()).data().count;

  /** Loads the user a route acts on; admins (and yourself) are protected. */
  async function target(req) {
    const uid = String(req.params.id);
    if (uid === req.auth.uid) throw new ApiError(400, 'You cannot do this to your own account.', 'validation');
    const u = await users.getUser(uid);
    if (!u) throw new ApiError(404, 'User not found.', 'not-found');
    if (u.userType === 'admin') throw new ApiError(403, 'Admin accounts cannot be changed here.', 'forbidden');
    return u;
  }

  // System monitoring: server health, services configured, and totals.
  r.get('/system', wrap(async (_req, res) => {
    const users_ = db().collection('users');
    const reqs = db().collection('blood_requests');
    const [total, donors, patients, disabled, requests, open] = await Promise.all([
      count(users_),
      count(users_.where('userType', '==', 'donor')),
      count(users_.where('userType', '==', 'patient')),
      count(users_.where('isActive', '==', false)),
      count(reqs),
      count(reqs.where('status', 'in', ['pending', 'accepted'])),
    ]);
    res.json({
      server: {
        uptimeSeconds: Math.round(process.uptime()),
        node: process.version,
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
        env: process.env.NODE_ENV || 'development',
      },
      services: {
        email: Boolean(process.env.BREVO_API_KEY || (process.env.SMTP_USER && process.env.SMTP_PASS)),
        ai: Boolean(process.env.GEMINI_API_KEY),
      },
      totals: { users: total, donors, patients, disabled, requests, openRequests: open },
    });
  }));

  // Enable / disable an account. A disabled user cannot sign in or use the API.
  r.patch('/users/:id', wrap(async (req, res) => {
    const active = req.body && req.body.isActive;
    if (typeof active !== 'boolean') throw new ApiError(400, 'isActive must be true or false.', 'validation');
    await target(req);
    const uid = String(req.params.id);
    await db().collection('users').doc(uid).update({ isActive: active, updatedAt: new Date().toISOString() });
    try {
      await auth().updateUser(uid, { disabled: !active });
      if (!active) await auth().revokeRefreshTokens(uid);
    } catch (e) {
      if (e.code !== 'auth/user-not-found') throw e;
    }
    res.json({ id: uid, isActive: active });
  }));

  // Permanently delete a user and everything that belongs to them.
  r.delete('/users/:id', wrap(async (req, res) => {
    await target(req);
    const uid = String(req.params.id);
    // Close their open requests so donors are not alerted for a deleted patient.
    const own = await db().collection('blood_requests').where('patientId', '==', uid).get();
    await Promise.all(own.docs
      .filter((d) => ['pending', 'accepted'].includes(d.data().status))
      .map((d) => d.ref.update({ status: 'cancelled', cancelledAt: new Date().toISOString(), cancelledBy: 'admin' })));
    await users.deleteUserEverywhere(uid);
    res.json({ id: uid, deleted: true });
  }));

  // Cancel an open request and tell the people involved.
  r.post('/requests/:id/cancel', wrap(async (req, res) => {
    const ref = db().collection('blood_requests').doc(String(req.params.id));
    const snap = await ref.get();
    if (!snap.exists) throw new ApiError(404, 'Request not found.', 'not-found');
    const cur = snap.data();
    if (['fulfilled', 'cancelled'].includes(cur.status)) {
      throw new ApiError(409, `This request is already ${cur.status}.`, 'closed');
    }
    await ref.update({ status: 'cancelled', cancelledAt: new Date().toISOString(), cancelledBy: 'admin' });
    const people = new Set([cur.patientId, ...(cur.acceptedDonors || [])].filter(Boolean));
    await Promise.all([...people].map((uid) => notify(uid, 'Request cancelled',
      'An administrator cancelled this blood request.', { type: 'cancelled', refId: ref.id })));
    res.json({ id: ref.id, status: 'cancelled' });
  }));

  return r;
};
