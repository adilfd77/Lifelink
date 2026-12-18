// Letters (any language) and spaces only, e.g. "Ali Khan" or an Urdu name.
const NAME_RE = /^[\p{L}\p{M} ]+$/u;

const { ApiError } = require('./errors');
const { GROUPS, DISORDERS, isGroup } = require('./domain/bloodData');

const bad = (msg) => new ApiError(400, msg, 'validation');

function normalizeCnic(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length !== 13) return null;
  return `${d.slice(0, 5)}-${d.slice(5, 12)}-${d.slice(12)}`;
}

/** Accepts 03XXXXXXXXX, 3XXXXXXXXX, +923XXXXXXXXX, 923XXXXXXXXX -> 03XXXXXXXXX */
function normalizePhone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('92') && d.length === 12) d = `0${d.slice(2)}`;
  if (d.length === 10 && d.startsWith('3')) d = `0${d}`;
  return /^03\d{9}$/.test(d) ? d : null;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

function validateRegister(body = {}) {
  const fullName = str(body.fullName);
  if (fullName.length < 2 || fullName.length > 80) throw bad('Enter your full name (2-80 characters).');
  if (!NAME_RE.test(fullName)) throw bad('Your name can contain letters and spaces only.');
  const cnic = normalizeCnic(body.cnic);
  if (!cnic) throw bad('CNIC must be 13 digits.');
  const phone = normalizePhone(body.phone);
  if (!phone) throw bad('Enter a valid phone number, e.g. 03001234567.');
  if (!isGroup(body.bloodGroup)) throw bad('Select a valid blood group.');
  if (!['donor', 'patient'].includes(body.userType)) throw bad('userType must be donor or patient.');
  const diseases = Array.isArray(body.diseases) ? [...new Set(body.diseases)] : [];
  if (diseases.some((d) => !DISORDERS.includes(d))) throw bad('Unknown condition selected.');
  const city = str(body.city);
  if (!city) throw bad('Select your city.');
  if (city.length > 60) throw bad('City is too long.');
  return { fullName, cnic, phone, bloodGroup: body.bloodGroup, userType: body.userType, diseases, city };
}

function validateEligibility(body = {}, now = new Date()) {
  const age = Number(body.age);
  if (!Number.isInteger(age) || age < 1 || age > 120) throw bad('Enter a valid age.');
  const weight = Number(body.weight);
  if (!Number.isFinite(weight) || weight < 20 || weight > 300) throw bad('Enter a valid weight (kg).');
  let lastDonationDate = null;
  if (body.lastDonationDate) {
    lastDonationDate = new Date(body.lastDonationDate);
    if (Number.isNaN(lastDonationDate.getTime())) throw bad('Invalid last donation date.');
    if (lastDonationDate > now) throw bad('Last donation date cannot be in the future.');
  }
  for (const k of ['hasChronicDisease', 'recentSurgeryOrTattoo', 'hasActiveInfection']) {
    if (typeof body[k] !== 'boolean') throw bad(`${k} must be true or false.`);
  }
  if (body.bloodGroup !== undefined && !isGroup(body.bloodGroup)) throw bad('Select a valid blood group.');
  return {
    age,
    weight,
    lastDonationDate,
    hasChronicDisease: body.hasChronicDisease,
    recentSurgeryOrTattoo: body.recentSurgeryOrTattoo,
    hasActiveInfection: body.hasActiveInfection,
    bloodGroup: body.bloodGroup,
  };
}

const LEVELS = ['Normal', 'Urgent', 'Critical'];

function validateRequestCommon(body = {}) {
  if (!isGroup(body.bloodGroup)) throw bad('Select a valid blood group.');
  const unitsRequired = Number(body.unitsRequired);
  if (!Number.isInteger(unitsRequired) || unitsRequired < 1 || unitsRequired > 20)
    throw bad('Units required must be between 1 and 20.');
  const hospitalName = str(body.hospitalName);
  if (!hospitalName || hospitalName.length > 120) throw bad('Enter the hospital name.');
  const city = str(body.city);
  if (!city || city.length > 60) throw bad('Enter the city.');
  const contactPhone = str(body.contactPhone);
  if (!/^[+\d][\d\s-]{6,19}$/.test(contactPhone)) throw bad('Enter a valid contact phone number.');
  const patientName = str(body.patientName).slice(0, 80);
  return { bloodGroup: body.bloodGroup, unitsRequired, hospitalName, city, contactPhone, patientName };
}

function validateRequest(body = {}) {
  const common = validateRequestCommon(body);
  if (!LEVELS.includes(body.emergencyLevel)) throw bad('Emergency level must be Normal, Urgent or Critical.');
  const additionalNotes = str(body.additionalNotes).slice(0, 500);
  return { ...common, emergencyLevel: body.emergencyLevel, additionalNotes };
}

const validateSos = (body) => validateRequestCommon(body);

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function validateEmail(raw) {
  const email = str(raw).toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw bad('Enter a valid e-mail address.');
  return email;
}

function validatePassword(raw) {
  if (typeof raw !== 'string' || raw.length < 6 || raw.length > 128) throw bad('Password must be 6-128 characters.');
  return raw;
}

function validateProfilePatch(body = {}) {
  const patch = {};
  if (body.fullName !== undefined) {
    const n = str(body.fullName);
    if (n.length < 2 || n.length > 80) throw bad('Enter your full name (2-80 characters).');
    if (!NAME_RE.test(n)) throw bad('Your name can contain letters and spaces only.');
    patch.fullName = n;
  }
  if (body.phone !== undefined) {
    const p = normalizePhone(body.phone);
    if (!p) throw bad('Enter a valid phone number, e.g. 03001234567.');
    patch.phone = p;
    patch.contactPhone = p;
  }
  if (body.city !== undefined) {
    const c = str(body.city);
    if (!c || c.length > 60) throw bad('Select your city.');
    patch.city = c;
  }
  if (body.bloodGroup !== undefined) {
    if (!isGroup(body.bloodGroup)) throw bad('Select a valid blood group.');
    patch.bloodGroup = body.bloodGroup;
  }
  if (body.isAvailable !== undefined) {
    if (typeof body.isAvailable !== 'boolean') throw bad('isAvailable must be true or false.');
    patch.isAvailable = body.isAvailable;
  }
  if (body.shareContact !== undefined) {
    if (typeof body.shareContact !== 'boolean') throw bad('shareContact must be true or false.');
    patch.shareContact = body.shareContact;
  }
  if (!Object.keys(patch).length) throw bad('Nothing to update.');
  return patch;
}

module.exports = {
  normalizeCnic, normalizePhone, validateRegister, validateEligibility,
  validateRequest, validateSos, validateEmail, validatePassword,
  validateProfilePatch, GROUPS,
};
