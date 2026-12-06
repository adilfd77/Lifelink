const express = require('express');
const rateLimit = require('express-rate-limit');
const { ApiError } = require('../errors');
const { validateRegister, validateProfilePatch } = require('../validation');
const { requireAuth, requireUser, wrap } = require('../middleware/auth');
const users = require('../services/users');
const { db, admin } = require('../config/firebase');

module.exports = function usersRouter() {
  const r = express.Router();
  const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

  async function me(uid) {
    const pub = await users.getUser(uid);
    if (!pub) throw new ApiError(404, 'Profile not found.', 'profile-not-found');
    const priv = (await users.getPrivate(uid)) || {};
    return { ...pub, cnic: priv.cnic || '', diseases: priv.diseases || [] };
  }

  // Creates the profile right after the Firebase account is created.
  // The e-mail comes from the verified token, never from the body.
  r.post('/register', registerLimiter, requireAuth, wrap(async (req, res) => {
    if (!req.auth.email) throw new ApiError(400, 'Your account has no e-mail address.', 'validation');
    const v = validateRegister(req.body);
    const uid = req.auth.uid;
    const pub = {
      uid,
      fullName: v.fullName,
      email: req.auth.email.toLowerCase(),
      userType: v.userType,
      phone: v.phone,
      contactPhone: v.phone,
      bloodGroup: v.bloodGroup,
      city: v.city,
      // Nobody is matched to requests until a donor passes the eligibility check.
      isAvailable: false,
      eligibilityChecked: false,
      reliabilityScore: 0.85,
      isActive: true,
      donationCount: 0,
      createdAt: new Date().toISOString(),
    };
    await users.registerUser(uid, pub, { uid, cnic: v.cnic, diseases: v.diseases, fcmTokens: [] });
    res.status(201).json(await me(uid));
  }));

  r.get('/me', requireAuth, wrap(async (req, res) => {
    res.json({ ...(await me(req.auth.uid)), emailVerified: req.auth.emailVerified });
  }));

  // Profile edits the user may make themselves.
  r.patch('/me', requireUser(), wrap(async (req, res) => {
    const patch = validateProfilePatch(req.body);
    if (patch.isAvailable === true && req.user.isEligible !== true) {
      throw new ApiError(403, 'Pass the donor eligibility check before turning availability on.', 'not-eligible');
    }
    if (patch.bloodGroup && req.user.userType === 'donor' && req.user.eligibilityChecked) {
      // A changed group invalidates the screening; the donor must check again.
      patch.eligibilityChecked = false;
      patch.isEligible = false;
      patch.isAvailable = false;
    }
    patch.updatedAt = new Date().toISOString();
    await db().collection('users').doc(req.auth.uid).update(patch);
    res.json(await me(req.auth.uid));
  }));

  // Push notifications: the app registers its FCM token after login.
  r.post('/me/fcm-token', requireUser(), wrap(async (req, res) => {
    const token = String(req.body.token || '').trim();
    if (token.length < 20 || token.length > 4096) throw new ApiError(400, 'Invalid device token.', 'validation');
    // One phone = one account: take the token away from anyone who used this phone before.
    const others = await db().collection('users_private').where('fcmTokens', 'array-contains', token).get();
    await Promise.all(others.docs
      .filter((d) => d.id !== req.auth.uid)
      .map((d) => d.ref.set({ fcmTokens: admin.firestore.FieldValue.arrayRemove(token) }, { merge: true })));
    await db().collection('users_private').doc(req.auth.uid).set(
      { fcmTokens: admin.firestore.FieldValue.arrayUnion(token) },
      { merge: true }
    );
    res.status(204).end();
  }));

  r.delete('/me/fcm-token', requireUser(), wrap(async (req, res) => {
    const token = String(req.body.token || '').trim();
    if (token) {
      await db().collection('users_private').doc(req.auth.uid).set(
        { fcmTokens: admin.firestore.FieldValue.arrayRemove(token) },
        { merge: true }
      );
    }
    res.status(204).end();
  }));

  // Deletes the profile data and the login.
  r.delete('/me', requireAuth, wrap(async (req, res) => {
    await users.deleteUserEverywhere(req.auth.uid);
    res.status(204).end();
  }));

  return r;
};
