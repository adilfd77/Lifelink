const { ApiError } = require('../errors');
const { auth: fbAuth, db } = require('../config/firebase');

/**
 * Every protected route verifies the Firebase ID token sent by the app
 * (Authorization: Bearer <token>) and then loads the user's profile, so
 * disabled accounts and wrong roles are rejected in one place.
 */
async function requireAuth(req, _res, next) {
  try {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) throw new ApiError(401, 'Missing sign-in token.', 'unauthenticated');
    let d;
    try {
      d = await fbAuth().verifyIdToken(m[1]);
    } catch (_) {
      throw new ApiError(401, 'Invalid or expired sign-in token.', 'unauthenticated');
    }
    req.auth = { uid: d.uid, email: d.email || null, emailVerified: d.email_verified === true };
    next();
  } catch (e) {
    next(e);
  }
}

/** Valid token AND verified e-mail. */
function requireVerified(req, res, next) {
  requireAuth(req, res, (err) => {
    if (err) return next(err);
    if (!req.auth.emailVerified) {
      return next(new ApiError(403, 'Please verify your account first.', 'email-not-verified'));
    }
    next();
  });
}

/**
 * Valid verified user with a profile, not disabled, and (optionally) one of
 * [roles]. The profile is available as req.user.
 */
function requireUser(...roles) {
  return (req, res, next) => {
    requireVerified(req, res, async (err) => {
      if (err) return next(err);
      try {
        const snap = await db().collection('users').doc(req.auth.uid).get();
        if (!snap.exists) throw new ApiError(404, 'Profile not found.', 'profile-not-found');
        const user = snap.data();
        if (user.isActive === false) {
          throw new ApiError(403, 'This account has been disabled by the administrator.', 'account-disabled');
        }
        if (roles.length && !roles.includes(user.userType)) {
          throw new ApiError(403, roles.length === 1 ? `Only ${roles[0]}s can do this.` : 'You are not allowed to do this.', 'forbidden');
        }
        req.user = user;
        next();
      } catch (e) {
        next(e);
      }
    });
  };
}

/** Wraps an async route handler so errors reach the error middleware. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { requireAuth, requireVerified, requireUser, wrap };
