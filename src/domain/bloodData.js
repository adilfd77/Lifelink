const GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const DISORDERS = ['Anemia', 'Thalassemia', 'Sickle cell disease'];

// Who each group can donate to (red blood cells).
const DONATE_TO = {
  'A+': ['A+', 'AB+'],
  'A-': ['A+', 'A-', 'AB+', 'AB-'],
  'B+': ['B+', 'AB+'],
  'B-': ['B+', 'B-', 'AB+', 'AB-'],
  'AB+': ['AB+'],
  'AB-': ['AB+', 'AB-'],
  'O+': ['A+', 'B+', 'AB+', 'O+'],
  'O-': ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'],
};

const isGroup = (g) => GROUPS.includes(g);
const canDonateTo = (g) => GROUPS.filter((x) => (DONATE_TO[g] || []).includes(x));
const canReceiveFrom = (g) => GROUPS.filter((x) => (DONATE_TO[x] || []).includes(g));
const isCompatible = (donorGroup, recipientGroup) =>
  (DONATE_TO[donorGroup] || []).includes(recipientGroup);

module.exports = { GROUPS, DISORDERS, isGroup, canDonateTo, canReceiveFrom, isCompatible };
