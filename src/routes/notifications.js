const express = require('express');
const { ApiError } = require('../errors');
const { requireUser, wrap } = require('../middleware/auth');
const { db } = require('../config/firebase');

module.exports = function notificationsRouter() {
  const r = express.Router();
  const col = () => db().collection('notifications');

  r.get('/', requireUser(), wrap(async (req, res) => {
    const snap = await col().where('userId', '==', req.auth.uid).orderBy('createdAt', 'desc').limit(100).get();
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json({ unread: items.filter((n) => n.read !== true).length, items });
  }));

  r.post('/read-all', requireUser(), wrap(async (req, res) => {
    const snap = await col().where('userId', '==', req.auth.uid).where('read', '==', false).get();
    const batch = db().batch();
    snap.docs.forEach((d) => batch.update(d.ref, { read: true }));
    await batch.commit();
    res.json({ updated: snap.size });
  }));

  r.post('/:id/read', requireUser(), wrap(async (req, res) => {
    const ref = col().doc(req.params.id);
    const s = await ref.get();
    if (!s.exists || s.data().userId !== req.auth.uid) throw new ApiError(404, 'Notification not found.', 'not-found');
    await ref.update({ read: true });
    res.status(204).end();
  }));

  return r;
};
