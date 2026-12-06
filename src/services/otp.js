const crypto = require('crypto');
const { ApiError } = require('../errors');
const { db, auth } = require('../config/firebase');
const { sendMail } = require('./mailer');

const TTL_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const PURPOSES = ['verify', 'login', 'reset'];

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const pepper = () => process.env.OTP_SECRET || '';
const key = (kind, email) => `${kind}_${sha(email.toLowerCase())}`;
const hashCode = (code, email) => sha(`${pepper()}|${email.toLowerCase()}|${code}`);
const col = () => db().collection('otp_codes');

const SUBJECTS = {
  verify: 'Verify your LifeLink account',
  login: 'Your LifeLink login code',
  reset: 'Reset your LifeLink password',
};

async function findUser(email) {
  try {
    return await auth().getUserByEmail(email);
  } catch (e) {
    if (e.code === 'auth/user-not-found') return null;
    throw e;
  }
}

/**
 * Sends a 6-digit code by e-mail. The answer is the same whether or not the
 * account exists, so the endpoint cannot be used to discover accounts.
 */
async function requestOtp(email, purpose) {
  if (!PURPOSES.includes(purpose)) throw new ApiError(400, 'Unknown purpose.', 'validation');
  const user = await findUser(email);
  if (!user || user.disabled) return;
  if (purpose === 'verify' && user.emailVerified) return;

  const ref = col().doc(key(purpose, email));
  const snap = await ref.get();
  if (snap.exists && Date.now() - snap.data().sentAt < RESEND_MS) {
    throw new ApiError(429, 'Please wait a minute before asking for another code.', 'too-soon');
  }
  const code = String(crypto.randomInt(100000, 1000000));
  await ref.set({
    hash: hashCode(code, email), expiresAt: Date.now() + TTL_MS, attempts: 0, sentAt: Date.now(),
  });
  try {
    await sendMail(
      email,
      SUBJECTS[purpose],
      `Your LifeLink code is ${code}.\n\nIt expires in 10 minutes. If you did not ask for it, ignore this e-mail.`
    );
  } catch (e) {
    // The e-mail never left: free the 1-minute lock so "Resend code" works at once.
    await ref.delete().catch(() => {});
    throw e;
  }
}

/** Checks (and consumes) a code. Throws when wrong, expired or used too often. */
async function consumeCode(email, purpose, code) {
  const ref = col().doc(key(purpose, email));
  const snap = await ref.get();
  const bad = () => new ApiError(400, 'Wrong or expired code.', 'invalid-code');
  if (!snap.exists) throw bad();
  const d = snap.data();
  if (Date.now() > d.expiresAt || d.attempts >= MAX_ATTEMPTS) {
    await ref.delete();
    throw bad();
  }
  const a = Buffer.from(d.hash, 'hex');
  const b = Buffer.from(hashCode(String(code).trim(), email), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    await ref.update({ attempts: d.attempts + 1 });
    throw bad();
  }
  await ref.delete();
}

/**
 * Verifies the code and completes the purpose:
 *   verify -> the Firebase account is marked verified
 *   login  -> returns a Firebase custom token (the app calls signInWithCustomToken)
 *   reset  -> returns a one-time resetToken for POST /api/auth/password/reset
 */
async function verifyOtp(email, purpose, code) {
  if (!PURPOSES.includes(purpose)) throw new ApiError(400, 'Unknown purpose.', 'validation');
  const user = await findUser(email);
  if (!user || user.disabled) throw new ApiError(400, 'Wrong or expired code.', 'invalid-code');
  await consumeCode(email, purpose, code);

  if (purpose === 'verify') {
    await auth().updateUser(user.uid, { emailVerified: true });
    return { verified: true };
  }
  if (purpose === 'login') {
    if (!user.emailVerified) await auth().updateUser(user.uid, { emailVerified: true });
    return { customToken: await auth().createCustomToken(user.uid) };
  }
  const resetToken = crypto.randomBytes(32).toString('hex');
  await col().doc(key('resettoken', email)).set({ hash: sha(resetToken), expiresAt: Date.now() + TTL_MS });
  return { resetToken };
}

async function resetPassword(email, resetToken, newPassword) {
  const ref = col().doc(key('resettoken', email));
  const snap = await ref.get();
  const bad = () => new ApiError(400, 'This reset link has expired. Start again.', 'invalid-code');
  if (!snap.exists) throw bad();
  const d = snap.data();
  const a = Buffer.from(d.hash, 'hex');
  const b = Buffer.from(sha(String(resetToken)), 'hex');
  if (Date.now() > d.expiresAt || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw bad();
  const user = await findUser(email);
  if (!user) throw bad();
  await auth().updateUser(user.uid, { password: newPassword });
  await auth().revokeRefreshTokens(user.uid);
  await ref.delete();
}

module.exports = { requestOtp, verifyOtp, resetPassword };
