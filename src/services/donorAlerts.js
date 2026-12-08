const { isCompatible } = require('../domain/bloodData');
const { inCoolingPeriod } = require('../domain/eligibility');
const users = require('./users');
const { notifyMany } = require('./notify');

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
  return ids.length;
}

module.exports = { alertDonors };
