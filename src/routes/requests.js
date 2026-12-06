const express = require('express');
const { ApiError } = require('../errors');
const { validateRequest, validateSos } = require('../validation');
const { isCompatible } = require('../domain/bloodData');
const { inCoolingPeriod, COOLING_DAYS } = require('../domain/eligibility');
const { requireUser, wrap } = require('../middleware/auth');
const users = require('../services/users');
const { notify, notifyMany } = require('../services/notify');
const { db, admin } = require('../config/firebase');

const DAY_MS = 86400000;
const fmt = (d) => `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;

module.exports = function requestsRouter() {
  const r = express.Router();
  const requests = () => db().collection('blood_requests');

  /** Atomically reads a request, computes a patch with fn(current) and applies it. */
  async function mutate(id, fn) {
    const ref = requests().doc(id);
    return db().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) throw new ApiError(404, 'Request not found.', 'not-found');
      const cur = s.data();
      const patch = fn(cur);
      if (patch && Object.keys(patch).length) tx.update(ref, patch);
      return { before: cur, after: { ...cur, ...patch } };
    });
  }

  const baseDoc = (id, uid, v, patientName) => ({
    requestId: id,
    patientId: uid,
    patientName: v.patientName || patientName || 'Patient',
    bloodGroup: v.bloodGroup,
    unitsRequired: v.unitsRequired,
    hospitalName: v.hospitalName,
    city: v.city,
    contactPhone: v.contactPhone,
    status: 'pending',
    acceptedDonors: [],
    declinedDonors: [],
    createdAt: new Date().toISOString(),
  });

  /** Alerts every eligible, compatible, rested donor of the same city. */
  async function alertDonors(doc, sos) {
    const donors = await users.listDonors();
    const ids = donors
      .filter((d) => d.uid !== doc.patientId)
      .filter((d) => d.isEligible === true && d.isAvailable !== false && d.isActive !== false)
      .filter((d) => !inCoolingPeriod(d.lastDonationDate))
      .filter((d) => isCompatible(d.bloodGroup, doc.bloodGroup))
      .filter((d) => String(d.city || '').trim().toLowerCase() === doc.city.trim().toLowerCase())
      .map((d) => d.uid);
    await notifyMany(
      ids,
      sos ? `Emergency SOS: ${doc.bloodGroup} needed` : `Blood request: ${doc.bloodGroup} needed`,
      `${doc.unitsRequired} unit(s) at ${doc.hospitalName}, ${doc.city}.`,
      { type: sos ? 'sos' : 'request', refId: doc.requestId }
    );
  }

  r.post('/', requireUser('patient'), wrap(async (req, res) => {
    const v = validateRequest(req.body);
    const id = requests().doc().id;
    const doc = {
      ...baseDoc(id, req.auth.uid, v, req.user.fullName),
      emergencyLevel: v.emergencyLevel,
      additionalNotes: v.additionalNotes,
      isEmergency: false,
    };
    await requests().doc(id).set(doc);
    await alertDonors(doc, false);
    res.status(201).json({ id });
  }));

  r.post('/sos', requireUser('patient'), wrap(async (req, res) => {
    const v = validateSos(req.body);
    const id = requests().doc().id;
    const doc = {
      ...baseDoc(id, req.auth.uid, v, req.user.fullName),
      emergencyLevel: 'CRITICAL_SOS',
      isEmergency: true,
    };
    await requests().doc(id).set(doc);
    await alertDonors(doc, true);
    res.status(201).json({ id });
  }));

  r.post('/:id/accept', requireUser('donor'), wrap(async (req, res) => {
    const donor = req.user;
    const uid = req.auth.uid;
    if (donor.eligibilityChecked !== true || donor.isEligible !== true) {
      throw new ApiError(403, 'Pass the donor eligibility check before accepting requests.', 'not-eligible');
    }
    if (inCoolingPeriod(donor.lastDonationDate)) {
      throw new ApiError(403, 'You donated recently and are still in the 3-month rest period.', 'not-eligible');
    }
    const { after } = await mutate(req.params.id, (cur) => {
      if (['fulfilled', 'cancelled'].includes(cur.status)) {
        throw new ApiError(409, `This request is already ${cur.status}.`, 'closed');
      }
      if (!isCompatible(donor.bloodGroup, cur.bloodGroup)) {
        throw new ApiError(403, `Blood group ${donor.bloodGroup} cannot donate to ${cur.bloodGroup}.`, 'incompatible');
      }
      const accepted = new Set(cur.acceptedDonors || []);
      accepted.add(uid);
      return {
        acceptedDonors: [...accepted],
        declinedDonors: (cur.declinedDonors || []).filter((u) => u !== uid),
        acceptedDonorName: donor.fullName || 'Verified Donor',
        status: 'accepted',
      };
    });
    await notify(after.patientId, 'A donor accepted your request',
      `${donor.fullName || 'A donor'} is on the way. Open the live map to follow.`,
      { type: 'accepted', refId: req.params.id });
    res.json({ id: req.params.id, status: after.status });
  }));

  r.post('/:id/decline', requireUser('donor'), wrap(async (req, res) => {
    const uid = req.auth.uid;
    const { after } = await mutate(req.params.id, (cur) => {
      const declined = new Set(cur.declinedDonors || []);
      declined.add(uid);
      const accepted = (cur.acceptedDonors || []).filter((u) => u !== uid);
      const patch = { declinedDonors: [...declined], acceptedDonors: accepted };
      if (cur.status === 'accepted' && accepted.length === 0) patch.status = 'pending';
      return patch;
    });
    res.json({ id: req.params.id, status: after.status });
  }));

  // The patient, or a donor who accepted, closes the request. Accepted donors
  // then start their 3-month rest period automatically.
  r.post('/:id/fulfill', requireUser(), wrap(async (req, res) => {
    const uid = req.auth.uid;
    const { before, after } = await mutate(req.params.id, (cur) => {
      const allowed = cur.patientId === uid || (cur.acceptedDonors || []).includes(uid);
      if (!allowed) throw new ApiError(403, 'You are not part of this request.', 'forbidden');
      if (cur.status === 'cancelled') throw new ApiError(409, 'This request was cancelled.', 'closed');
      if (cur.status === 'fulfilled') return {}; // already closed: no second round of side effects
      return { status: 'fulfilled', fulfilledAt: new Date().toISOString() };
    });
    if (before.status !== 'fulfilled') {
      const now = new Date();
      const next = new Date(now.getTime() + COOLING_DAYS * DAY_MS);
      for (const donorId of after.acceptedDonors || []) {
        const ref = db().collection('users').doc(donorId);
        const snap = await ref.get();
        if (!snap.exists) continue;
        const rel = Number(snap.data().reliabilityScore) || 0.85;
        await ref.update({
          lastDonationDate: now.toISOString(),
          nextEligibleDate: next.toISOString(),
          reliabilityScore: Math.min(1, rel + 0.02),
          donationCount: admin.firestore.FieldValue.increment(1),
        });
        await notify(donorId, 'Thank you for donating',
          `Your 3-month rest period has started. You can donate again after ${fmt(next)}.`,
          { type: 'thanks', refId: req.params.id });
      }
    }
    res.json({ id: req.params.id, status: after.status });
  }));

  return r;
};
