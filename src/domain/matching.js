const { isCompatible } = require('./bloodData');
const { COOLING_DAYS } = require('./eligibility');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Ranks compatible donors 0-100 (same scoring as the app's matching screen). */
function rankDonors(donors, { bloodGroup, city }, now = new Date()) {
  const ranked = [];
  for (const donor of donors) {
    if (!isCompatible(donor.bloodGroup, bloodGroup)) continue;
    const last = donor.lastDonationDate ? new Date(donor.lastDonationDate) : null;
    const days = last && !Number.isNaN(last.getTime()) ? Math.floor((now - last) / DAY_MS) : null;
    if (days !== null && days < COOLING_DAYS) continue;

    let score = 0;
    const breakdown = [];
    const exact = donor.bloodGroup === bloodGroup;
    score += exact ? 35 : 25;
    breakdown.push(exact ? 'Exact group match (+35)' : 'Compatible blood group (+25)');

    const sameCity = String(donor.city || '').trim().toLowerCase() === String(city || '').trim().toLowerCase();
    score += sameCity ? 30 : 10;
    breakdown.push(sameCity ? `Located in ${city} (+30)` : 'Outside primary city (+10)');

    const rel = Math.min(20, Math.max(0, (Number(donor.reliabilityScore) || 0.85) * 20));
    score += rel;
    breakdown.push(`Reliability index (+${rel.toFixed(1)})`);

    if (days === null) {
      score += 15;
      breakdown.push('First-time ready donor (+15)');
    } else if (days >= 180) {
      score += 15;
      breakdown.push('Fully rested (>6 months) (+15)');
    } else {
      score += 10;
      breakdown.push('Rested (>3 months) (+10)');
    }

    const grade = score >= 85 ? 'High Priority' : score >= 70 ? 'Strong Match' : 'Moderate';
    ranked.push({ donor, score, exact, grade, breakdown });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

module.exports = { rankDonors };
