const express = require('express');
const rateLimit = require('express-rate-limit');
const { ApiError } = require('../errors');
const { requireUser, wrap } = require('../middleware/auth');
const { askAssistant } = require('../services/assistant');
const users = require('../services/users');

const MAX_MSG = 1000;
const MAX_TURNS = 10;

module.exports = function chatRouter() {
  const r = express.Router();

  // Protects your Gemini quota: 15 questions per minute per signed-in user.
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 15,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.auth?.uid || req.ip,
    handler: (_req, _res, next) => next(new ApiError(429, 'Too many questions. Wait a minute.', 'rate-limited')),
  });

  r.post('/', requireUser(), limiter, wrap(async (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message) throw new ApiError(400, 'Type a question first.', 'validation');
    if (message.length > MAX_MSG) throw new ApiError(400, `Keep your question under ${MAX_MSG} characters.`, 'validation');

    // Earlier turns (optional), validated and trimmed.
    const raw = Array.isArray(req.body?.history) ? req.body.history.slice(-MAX_TURNS) : [];
    const turns = raw
      .filter((m) => m && (m.role === 'user' || m.role === 'model') && typeof m.text === 'string' && m.text.trim())
      .map((m) => ({ role: m.role, text: m.text.trim().slice(0, 1500) }));
    while (turns.length && turns[0].role !== 'user') turns.shift(); // Gemini wants to start with a user turn
    const history = [...turns, { role: 'user', text: message }];

    // Facts come from the server's own database, never from the app.
    const u = req.user;
    // Only count donors when the question is about them (saves a slow database read).
    const wantsCount = /donor|available|how many|count|stock/i.test(message);
    const donors = wantsCount ? await users.listDonors() : null;
    const facts = {
      bloodGroup: u.bloodGroup,
      userType: u.userType,
      city: u.city,
      eligibilityChecked: u.eligibilityChecked === true,
      isEligible: u.isEligible === true,
      nextEligibleDate: u.nextEligibleDate || null,
      donorCount: donors ? donors.filter((d) => d.isEligible === true && d.isAvailable !== false && d.isActive !== false).length : undefined,
    };

    const t0 = Date.now();
    const reply = await askAssistant({ history, facts });
    console.log(`chat answered in ${Date.now() - t0} ms`);
    res.json({ reply });
  }));

  return r;
};
