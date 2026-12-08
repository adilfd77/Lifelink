const express = require('express');
const { ApiError } = require('../errors');
const { validateRequest, validateSos } = require('../validation');
const { isCompatible } = require('../domain/bloodData');
const { inCoolingPeriod, COOLING_DAYS } = require('../domain/eligibility');
const { requireUser, wrap } = require('../middleware/auth');
const users = require('../services/users');
const { notify, notifyMany } = require('../services/notify');
const { alertDonors } = require('../services/donorAlerts');
const { listAdminIds, findDuplicates, computeFlags } = require('../services/verification');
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

  const verifications = () => db().collection('blood_request_verifications');
  const documents = () => db().collection('request_documents');
  const stamp = (by, role, action, note = '') => ({ at: new Date().toISOString(), by, role, action, note });

  // SOS step 1 + 3: the patient submits the request; the system checks the
  // fields and looks for duplicates. Donors are NOT alerted until an admin
  // verifies the request (see routes/verifications.js).
  r.post('/sos', requireUser('patient'), wrap(async (req, res) => {
    const v = validateSos(req.body);
    const id = requests().doc().id;
    const verificationId = verifications().doc().id;
    const base = baseDoc(id, req.auth.uid, v, req.user.fullName);
    const duplicates = await findDuplicates(req.auth.uid, base);
    const flags = computeFlags({
      duplicates, unitsRequired: v.unitsRequired, city: v.city, patientCity: req.user.city,
    });
    const doc = {
      ...base,
      emergencyLevel: 'CRITICAL_SOS',
      isEmergency: true,
      verificationStatus: 'pending',
      verificationId,
      verificationNote: '',
      documentCount: 0,
      duplicateFlag: duplicates.length > 0,
      duplicateOf: duplicates,
    };
    const verification = {
      verificationId,
      requestId: id,
      patientId: req.auth.uid,
      patientName: doc.patientName,
      patientPhone: v.contactPhone,
      bloodGroup: v.bloodGroup,
      unitsRequired: v.unitsRequired,
      hospitalName: v.hospitalName,
      city: v.city,
      status: 'pending', // pending | verified | rejected | more_info_required
      documents: [],
      documentCount: 0,
      documentUrl: null,
      duplicateFlag: duplicates.length > 0,
      duplicateOf: duplicates,
      flags,
      reviewedBy: null,
      reviewDate: null,
      rejectionReason: null,
      createdAt: doc.createdAt,
      history: [stamp(req.auth.uid, 'patient', 'submitted')],
    };
    const batch = db().batch();
    batch.set(requests().doc(id), doc);
    batch.set(verifications().doc(verificationId), verification);
    await batch.commit();
    res.status(201).json({ id, verificationId, verificationStatus: 'pending', duplicateFlag: doc.duplicateFlag });
  }));

  // SOS step 2: supporting documents (PDF / JPG / PNG, private, stored server-side).
  const DOC_TYPES = ['prescription', 'requisition', 'hospital_request', 'medical_report', 'other'];
  const MAX_BYTES = 700000; // keeps one Firestore document under its 1 MiB limit
  const MAX_DOCS = 5;
  const MAGIC = {
    'application/pdf': (b) => b.slice(0, 4).toString('latin1') === '%PDF',
    'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/png': (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  };

  r.post('/:id/documents', requireUser('patient'), wrap(async (req, res) => {
    const { fileName, mimeType, dataBase64, docType } = req.body || {};
    const name = typeof fileName === 'string' ? fileName.trim().slice(0, 120) : '';
    if (!name) throw new ApiError(400, 'File name is missing.', 'validation');
    if (!MAGIC[mimeType]) throw new ApiError(400, 'Only PDF, JPG or PNG files are accepted.', 'validation');
    if (typeof dataBase64 !== 'string' || !dataBase64) throw new ApiError(400, 'The file is empty.', 'validation');
    const buf = Buffer.from(dataBase64.replace(/^data:[^,]*,/, ''), 'base64');
    if (buf.length === 0) throw new ApiError(400, 'The file is empty.', 'validation');
    if (buf.length > MAX_BYTES) {
      throw new ApiError(400, `File is too large (max ${Math.round(MAX_BYTES / 1000)} KB). Use a smaller file or a photo.`, 'validation');
    }
    if (!MAGIC[mimeType](buf)) throw new ApiError(400, 'The file content does not match its type.', 'validation');
    const type = DOC_TYPES.includes(docType) ? docType : 'other';

    const reqRef = requests().doc(req.params.id);
    const snap = await reqRef.get();
    if (!snap.exists) throw new ApiError(404, 'Request not found.', 'not-found');
    const cur = snap.data();
    if (cur.patientId !== req.auth.uid || cur.isEmergency !== true || !cur.verificationId) {
      throw new ApiError(403, 'You cannot add documents to this request.', 'forbidden');
    }
    if (!['pending', 'more_info_required'].includes(cur.verificationStatus)) {
      throw new ApiError(409, 'This request has already been reviewed.', 'closed');
    }
    if ((cur.documentCount || 0) >= MAX_DOCS) {
      throw new ApiError(409, `You can attach up to ${MAX_DOCS} documents.`, 'validation');
    }

    const docId = documents().doc().id;
    const meta = {
      docId, fileName: name, mimeType, size: buf.length, docType: type, uploadedAt: new Date().toISOString(),
    };
    const batch = db().batch();
    batch.set(documents().doc(docId), {
      ...meta, requestId: cur.requestId, patientId: req.auth.uid, dataBase64: buf.toString('base64'),
    });
    batch.update(verifications().doc(cur.verificationId), {
      documents: admin.firestore.FieldValue.arrayUnion(meta),
      documentCount: admin.firestore.FieldValue.increment(1),
      documentUrl: `/api/verifications/documents/${docId}`,
      history: admin.firestore.FieldValue.arrayUnion(stamp(req.auth.uid, 'patient', 'document_added', name)),
    });
    batch.update(reqRef, { documentCount: admin.firestore.FieldValue.increment(1) });
    await batch.commit();

    if ((cur.documentCount || 0) === 0 && cur.verificationStatus === 'pending') {
      await notifyMany(await listAdminIds(), 'SOS request ready for review',
        `${cur.bloodGroup}, ${cur.unitsRequired} unit(s) at ${cur.hospitalName} has a supporting document.`,
        { type: 'verification', refId: cur.requestId });
    }
    res.status(201).json({ docId, fileName: name, size: buf.length });
  }));

  // The patient's own view of the verification case (documents, status, reviewer message).
  r.get('/:id/verification', requireUser('patient'), wrap(async (req, res) => {
    const snap = await requests().doc(req.params.id).get();
    if (!snap.exists) throw new ApiError(404, 'Request not found.', 'not-found');
    const cur = snap.data();
    if (cur.patientId !== req.auth.uid) throw new ApiError(403, 'This is not your request.', 'forbidden');
    if (!cur.verificationId) return res.json({ status: 'verified', documents: [], history: [] });
    const v = (await verifications().doc(cur.verificationId).get()).data() || {};
    res.json({
      status: v.status,
      documents: v.documents || [],
      rejectionReason: v.rejectionReason || null,
      moreInfoMessage: v.moreInfoMessage || null,
      duplicateFlag: v.duplicateFlag === true,
      history: (v.history || []).map((h) => ({ at: h.at, role: h.role, action: h.action, note: h.note || '' })),
    });
  }));

  // The patient answers "More information required" and sends the request back for review.
  r.post('/:id/resubmit', requireUser('patient'), wrap(async (req, res) => {
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    const { after } = await mutate(req.params.id, (cur) => {
      if (cur.patientId !== req.auth.uid || cur.isEmergency !== true) {
        throw new ApiError(403, 'You cannot change this request.', 'forbidden');
      }
      if (cur.verificationStatus !== 'more_info_required') {
        throw new ApiError(409, 'This request is not waiting for more information.', 'closed');
      }
      return { verificationStatus: 'pending', verificationNote: '' };
    });
    await verifications().doc(after.verificationId).update({
      status: 'pending',
      history: admin.firestore.FieldValue.arrayUnion(stamp(req.auth.uid, 'patient', 'resubmitted', note)),
    });
    await notifyMany(await listAdminIds(), 'SOS request updated',
      `${after.patientName} sent more information for the ${after.bloodGroup} request.`,
      { type: 'verification', refId: after.requestId });
    res.json({ id: req.params.id, verificationStatus: 'pending' });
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
      if (cur.isEmergency === true && cur.verificationStatus && cur.verificationStatus !== 'verified') {
        throw new ApiError(403, 'This SOS is still waiting for verification.', 'not-verified');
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
