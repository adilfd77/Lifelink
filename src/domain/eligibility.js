const COOLING_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const fmt = (d) => `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;

/**
 * Screening rules (mirror of the app's EligibilityService).
 * profile: { age, weight, lastDonationDate: Date|null, hasChronicDisease,
 *            recentSurgeryOrTattoo, hasActiveInfection, diseases: string[] }
 */
function evaluate(profile, now = new Date()) {
  const reasons = [];
  let nextEligibleDate = null;
  let daysRemaining = null;

  if (profile.lastDonationDate) {
    const diff = Math.floor((now - profile.lastDonationDate) / DAY_MS);
    if (diff < COOLING_DAYS) {
      daysRemaining = COOLING_DAYS - diff;
      nextEligibleDate = new Date(profile.lastDonationDate.getTime() + COOLING_DAYS * DAY_MS);
      reasons.push(
        `Donated less than 3 months ago. You must wait ${daysRemaining} more day(s) (Available: ${fmt(nextEligibleDate)}).`
      );
    }
  }
  if (profile.age < 18) reasons.push('Minimum age for blood donation is 18 years.');
  else if (profile.age > 65) reasons.push('Maximum safe age for blood donation is 65 years.');
  if (profile.weight < 50) reasons.push('Minimum body weight requirement is 50 kg.');
  if (profile.hasChronicDisease)
    reasons.push('Chronic conditions (e.g., Hepatitis, HIV, severe cardiac disease) disqualify donation.');
  if (profile.recentSurgeryOrTattoo)
    reasons.push('Surgery, major medical procedures, or tattoos within the last 6 months require a deferral period.');
  if (profile.hasActiveInfection)
    reasons.push('Active fever, flu, or antibiotic treatment requires complete recovery before donating.');

  const d = profile.diseases || [];
  if (d.includes('Thalassemia'))
    reasons.push('Thalassemia: people living with thalassemia cannot donate blood.');
  if (d.includes('Sickle cell disease'))
    reasons.push('Sickle cell disease: people living with sickle cell disease cannot donate blood.');
  if (d.includes('Anemia'))
    reasons.push('Anemia: you can donate only after your hemoglobin is back to a normal level and a doctor confirms it.');

  return { isEligible: reasons.length === 0, reasons, nextEligibleDate, daysRemaining };
}

/** True while a donor is still inside the 90-day rest period. */
function inCoolingPeriod(lastDonationIso, now = new Date()) {
  if (!lastDonationIso) return false;
  const last = new Date(lastDonationIso);
  if (Number.isNaN(last.getTime())) return false;
  return Math.floor((now - last) / DAY_MS) < COOLING_DAYS;
}

module.exports = { evaluate, inCoolingPeriod, COOLING_DAYS };
