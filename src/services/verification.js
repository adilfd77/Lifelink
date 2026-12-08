const { db } = require('../config/firebase');

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const DAY_MS = 86400000;

/** Ids of every administrator (they review SOS requests). */
async function listAdminIds() {
  const snap = await db().collection('users').where('userType', '==', 'admin').get();
  return snap.docs.filter((d) => d.data().isActive !== false).map((d) => d.id);
}

/**
 * Possible duplicates of an SOS: same patient + blood group + hospital and
 * either still active or created in the last 24 h. They are only FLAGGED for
 * the reviewer (a patient may truly need more units), never rejected.
 */
async function findDuplicates(patientId, candidate) {
  const snap = await db().collection('blood_requests').where('patientId', '==', patientId).get();
  const now = Date.now();
  return snap.docs
    .map((d) => d.data())
    .filter((r) => r.requestId !== candidate.requestId)
    .filter((r) => r.bloodGroup === candidate.bloodGroup)
    .filter((r) => norm(r.hospitalName) === norm(candidate.hospitalName))
    .filter((r) => r.verificationStatus !== 'rejected' && r.status !== 'cancelled')
    .filter((r) => {
      const active = ['pending', 'accepted'].includes(r.status);
      const recent = now - new Date(r.createdAt).getTime() < DAY_MS;
      return active || recent;
    })
    .map((r) => r.requestId);
}

/** Consistency notes shown to the reviewer. */
function computeFlags({ duplicates, unitsRequired, city, patientCity }) {
  const flags = [];
  if (duplicates.length) flags.push(`Possible duplicate of ${duplicates.length} earlier request(s)`);
  if (unitsRequired > 6) flags.push(`High number of units (${unitsRequired})`);
  if (patientCity && norm(patientCity) !== norm(city)) {
    flags.push(`Request city (${city}) differs from the patient's profile city (${patientCity})`);
  }
  return flags;
}

module.exports = { listAdminIds, findDuplicates, computeFlags };
