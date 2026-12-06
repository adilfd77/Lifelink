const express = require('express');
const { ApiError } = require('../errors');
const { validateEligibility } = require('../validation');
const { evaluate } = require('../domain/eligibility');
const { rankDonors } = require('../domain/matching');
const { isGroup } = require('../domain/bloodData');
const { requireUser, wrap } = require('../middleware/auth');
const users = require('../services/users');
const { db } = require('../config/firebase');

module.exports = function donorsRouter() {
  const r = express.Router();

  // The server decides eligibility; the app only submits the answers.
  r.post('/eligibility', requireUser('donor'), wrap(async (req, res) => {
    const uid = req.auth.uid;
    const profile = req.user;
    const v = validateEligibility(req.body, new Date());
    const priv = (await users.getPrivate(uid)) || {};
    const result = evaluate({ ...v, diseases: priv.diseases || [] }, new Date());

    const patch = {
      eligibilityChecked: true,
      isEligible: result.isEligible,
      age: v.age,
      weight: v.weight,
      bloodGroup: v.bloodGroup || profile.bloodGroup,
      lastDonationDate: v.lastDonationDate ? v.lastDonationDate.toISOString() : null,
      nextEligibleDate: result.nextEligibleDate ? result.nextEligibleDate.toISOString() : null,
      eligibilityCheckedAt: new Date().toISOString(),
    };
    if (!result.isEligible) patch.isAvailable = false;
    else if (profile.eligibilityChecked !== true) patch.isAvailable = true; // first successful check
    await db().collection('users').doc(uid).update(patch);

    res.json({
      isEligible: result.isEligible,
      reasons: result.reasons,
      nextEligibleDate: patch.nextEligibleDate,
      daysRemaining: result.daysRemaining,
    });
  }));

  // Ranked, compatible, eligible and available donors for a request.
  r.get('/match', requireUser(), wrap(async (req, res) => {
    const bloodGroup = String(req.query.bloodGroup || '');
    if (!isGroup(bloodGroup)) throw new ApiError(400, 'Select a valid blood group.', 'validation');
    const city = String(req.query.city || '');
    const donors = (await users.listDonors()).filter(
      (d) => d.isEligible === true && d.isAvailable !== false && d.isActive !== false && d.uid !== req.auth.uid
    );
    const ranked = rankDonors(donors, { bloodGroup, city }, new Date()).slice(0, 50);
    res.json({
      matches: ranked.map((m) => ({
        uid: m.donor.uid,
        fullName: m.donor.fullName,
        bloodGroup: m.donor.bloodGroup,
        city: m.donor.city || null,
        contactPhone: m.donor.shareContact === false ? null : m.donor.phone || m.donor.contactPhone || null,
        lastDonationDate: m.donor.lastDonationDate || null,
        score: m.score,
        grade: m.grade,
        exactMatch: m.exact,
        breakdown: m.breakdown,
      })),
    });
  }));

  return r;
};
