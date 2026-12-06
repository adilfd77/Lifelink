const { db, messaging } = require('../config/firebase');

/**
 * Real-time notifications: every notification is stored in Firestore (the
 * app listens to it live) and pushed to the user's devices with Firebase
 * Cloud Messaging.
 */
async function sendPush(userId, title, body, data) {
  try {
    const priv = await db().collection('users_private').doc(userId).get();
    const tokens = (priv.exists && priv.data().fcmTokens) || [];
    if (!tokens.length) return;
    const res = await messaging().sendEachForMulticast({
      tokens,
      notification: { title, body },
      data,
      android: { priority: 'high', notification: { channelId: 'lifelink_alerts' } },
    });
    const dead = [];
    res.responses.forEach((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
        dead.push(tokens[i]);
      }
    });
    if (dead.length) {
      await db().collection('users_private').doc(userId).update({ fcmTokens: tokens.filter((t) => !dead.includes(t)) });
    }
  } catch (e) {
    console.error('push failed', userId, e.message);
  }
}

async function notify(userId, title, body, { type = 'info', refId = null } = {}) {
  if (!userId) return;
  await db().collection('notifications').add({
    userId, title, body, type, refId, read: false, createdAt: new Date().toISOString(),
  });
  await sendPush(userId, title, body, { type, refId: refId || '' });
}

/** Notifies many users, a few at a time. */
async function notifyMany(userIds, title, body, opts) {
  const ids = [...new Set(userIds)];
  for (let i = 0; i < ids.length; i += 20) {
    await Promise.all(ids.slice(i, i + 20).map((id) => notify(id, title, body, opts)));
  }
  return ids.length;
}

module.exports = { notify, notifyMany };
