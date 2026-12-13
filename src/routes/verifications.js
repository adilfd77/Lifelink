const express = require('express');
const { ApiError } = require('../errors');
const { requireUser, wrap } = require('../middleware/auth');
const { db, admin } = require('../config/firebase');
const { notify } = require('../services/notify');
const { alertDonors } = require('../services/donorAlerts');

const STATUSES = ['pending', 'verified', 'rejected', 'more_info_required'];
const LABEL = { verified: 'Verified', rejected: 'Rejected', more_info_required: 'More information required' };

/**
 * SOS verification (admin side). The AI checks first (routes/requests.js, services/docCheck.js);
 * administrators handle cases the AI could not decide, and can reverse an AI approval.
 *   GET  /api/verifications?status=pending   list (admin)
 *   GET  /api/verifications/counts           numbers per status (admin)
 *   GET  /api/verifications/:id              one case with possible duplicates (admin)
 *   GET  /api/verifications/documents/:docId a private document (admin or the patient who owns it)
 *   POST /api/verifications/:id/decision     verified | rejected | more_info_required (admin)
 * Documents are only ever served here, after these checks. Firestore rules give
 * the app no direct access to them.
 */
module.exports = function verificationsRouter() {
  const r = express.Router();
  const col = () => db().collection('blood_request_verifications');
  const requests = () => db().collection('blood_requests');

  r.get('/counts', requireUser('admin'), wrap(async (_req, res) => {
    const out = {};
    await Promise.all(STATUSES.map(async (s) => {
      out[s] = (await col().where('status', '==', s).count().get()).data().count;
    }));
    res.json(out);
  }));

  r.get('/', requireUser('admin'), wrap(async (req, res) => {
    const status = String(req.query.status || 'pending');
    let q = col();
    if (status !== 'all') {
      if (!STATUSES.includes(status)) throw new ApiError(400, 'Unknown status.', 'validation');
      q = q.where('status', '==', status);
    }
    const snap = await q.limit(200).get();
    const items = snap.docs.map((d) => d.data())
      .filter((v) => v.status !== 'draft') // drafts are not submitted yet
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ items });
  }));

  // Declared BEFORE "/:id" so "documents" is not read as an id.
  r.get('/documents/:docId', requireUser(), wrap(async (req, res) => {
    const snap = await db().collection('request_documents').doc(String(req.params.docId)).get();
    if (!snap.exists) throw new ApiError(404, 'Document not found.', 'not-found');
    const d = snap.data();
    if (req.user.userType !== 'admin' && d.patientId !== req.auth.uid) {
      throw new ApiError(403, 'You are not allowed to open this document.', 'forbidden');
    }
    res.set('Cache-Control', 'no-store');
    res.json({ docId: d.docId, fileName: d.fileName, mimeType: d.mimeType, size: d.size, dataBase64: d.dataBase64 });
  }));

  r.get('/:id', requireUser('admin'), wrap(async (req, res) => {
    const s = await col().doc(String(req.params.id)).get();
    if (!s.exists) throw new ApiError(404, 'Case not found.', 'not-found');
    const v = s.data();
    const dupDocs = await Promise.all((v.duplicateOf || []).slice(0, 10).map((id) => requests().doc(id).get()));
    const duplicates = dupDocs.filter((d) => d.exists).map((d) => {
      const m = d.data();
      return {
        requestId: m.requestId, bloodGroup: m.bloodGroup, unitsRequired: m.unitsRequired,
        hospitalName: m.hospitalName, status: m.status, verificationStatus: m.verificationStatus || null,
        createdAt: m.createdAt,
      };
    });
    const patient = (await db().collection('users').doc(v.patientId).get()).data() || {};
    res.json({
      ...v,
      duplicates,
      patient: { fullName: patient.fullName || v.patientName, phone: patient.phone || v.patientPhone, city: patient.city || null, bloodGroup: patient.bloodGroup || null },
    });
  }));

  r.post('/:id/decision', requireUser('admin'), wrap(async (req, res) => {
    const decision = String(req.body?.decision || '');
    if (!['verified', 'rejected', 'more_info_required'].includes(decision)) {
      throw new ApiError(400, 'Decision must be verified, rejected or more_info_required.', 'validation');
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (decision !== 'verified' && reason.length < 3) {
      throw new ApiError(400, decision === 'rejected' ? 'Write the reason for rejecting.' : 'Tell the patient what is missing.', 'validation');
    }

    const vRef = col().doc(String(req.params.id));
    const now = new Date().toISOString();
    const { v, rq } = await db().runTransaction(async (tx) => {
      const vs = await tx.get(vRef);
      if (!vs.exists) throw new ApiError(404, 'Case not found.', 'not-found');
      const cur = vs.data();
      // An administrator decides pending cases, and may also reverse an approval the AI gave.
      const revokeAi = cur.status === 'verified' && cur.reviewedBy === 'ai' && decision === 'rejected';
      if (cur.status !== 'pending' && !revokeAi) {
        throw new ApiError(409, `This case is already "${LABEL[cur.status] || cur.status}" or waiting for the patient.`, 'closed');
      }
      if (decision === 'verified' && !(cur.documentCount > 0)) {
        throw new ApiError(400, 'Cannot verify: the patient has not uploaded a supporting document.', 'validation');
      }
      const rRef = requests().doc(cur.requestId);
      const rs = await tx.get(rRef);
      if (!rs.exists) throw new ApiError(404, 'The request no longer exists.', 'not-found');
      const patch = {
        status: decision,
        reviewedBy: req.auth.uid,
        reviewDate: now,
        rejectionReason: decision === 'rejected' ? reason : null,
        moreInfoMessage: decision === 'more_info_required' ? reason : null,
        history: admin.firestore.FieldValue.arrayUnion({
          at: now, by: req.auth.uid, role: 'admin', action: decision, note: reason,
          reviewer: req.user.fullName || 'Admin',
        }),
      };
      tx.update(vRef, patch);
      const reqPatch = { verificationStatus: decision, verificationNote: reason };
      if (decision === 'rejected') {
        reqPatch.status = 'cancelled'; // a rejected SOS is closed
      }
      tx.update(rRef, reqPatch);
      return { v: cur, rq: { ...rs.data(), ...reqPatch } };
    });

    const messages = {
      verified: ['Your SOS request was verified', 'Donors are being notified now.'],
      rejected: ['Your SOS request was rejected', reason],
      more_info_required: ['More information needed for your SOS', reason],
    };
    await notify(v.patientId, messages[decision][0], messages[decision][1], { type: 'verification', refId: v.requestId });

    let alerted = 0;
    if (decision === 'verified') alerted = await alertDonors(rq, true); // step 6: now donors are notified
    res.json({ id: v.verificationId, status: decision, donorsAlerted: alerted });
  }));

  return r;
};
