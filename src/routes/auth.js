const express = require('express');
const rateLimit = require('express-rate-limit');
const { validateEmail, validatePassword } = require('../validation');
const otp = require('../services/otp');
const { ApiError } = require('../errors');
const { wrap } = require('../middleware/auth');

/** Public endpoints (no token yet): one-time codes and password reset. */
module.exports = function authRouter() {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
  r.use(limiter);

  // body: { email, purpose: 'verify' | 'login' | 'reset' }
  r.post('/otp/request', wrap(async (req, res) => {
    const email = validateEmail(req.body.email);
    await otp.requestOtp(email, String(req.body.purpose || ''));
    res.json({ ok: true, message: 'If the account exists, a code was sent to its e-mail.' });
  }));

  // body: { email, purpose, code } -> { verified } | { customToken } | { resetToken }
  r.post('/otp/verify', wrap(async (req, res) => {
    const email = validateEmail(req.body.email);
    const code = String(req.body.code || '').trim();
    if (!/^\d{6}$/.test(code)) throw new ApiError(400, 'Enter the 6-digit code.', 'validation');
    res.json(await otp.verifyOtp(email, String(req.body.purpose || ''), code));
  }));

  // body: { email, resetToken, newPassword }
  r.post('/password/reset', wrap(async (req, res) => {
    const email = validateEmail(req.body.email);
    const password = validatePassword(req.body.newPassword);
    await otp.resetPassword(email, String(req.body.resetToken || ''), password);
    res.json({ ok: true });
  }));

  return r;
};
