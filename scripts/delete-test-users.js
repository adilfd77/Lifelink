/**
 * Deletes every account EXCEPT administrators, so the same e-mails and CNICs
 * can register again. It removes, for each deleted user:
 *   - the Firebase login (so the e-mail is free again)
 *   - Firestore profile, private data, CNIC lock, notifications
 *   - their blood requests, SOS documents and verification records
 * and it also clears old one-time codes and leftover CNIC locks.
 *
 *   npm run delete-test-users                       -> DRY RUN (only lists)
 *   npm run delete-test-users -- --yes              -> really deletes
 *   npm run delete-test-users -- --yes --keep a@gmail.com --keep b@gmail.com
 *                                                   -> also keep these e-mails
 *
 * Needs the same .env as the backend (service-account key). It works on the
 * Firebase project in that key, i.e. your real LifeLink data.
 */
require('dotenv').config();
const { init, auth, db } = require('../src/config/firebase');
const users = require('../src/services/users');

const args = process.argv.slice(2);
const YES = args.includes('--yes');
const keepEmails = new Set();
args.forEach((a, i) => {
  if (a === '--keep' && args[i + 1]) keepEmails.add(args[i + 1].trim().toLowerCase());
});

async function allLogins() {
  const out = [];
  let token;
  do {
    const page = await auth().listUsers(1000, token);
    out.push(...page.users);
    token = page.pageToken;
  } while (token);
  return out;
}

async function deleteByPatient(collection, uid) {
  const snap = await db().collection(collection).where('patientId', '==', uid).get();
  await Promise.all(snap.docs.map((d) => db().recursiveDelete(d.ref)));
  return snap.size;
}

async function main() {
  init();
  const d = db();

  // 1) Who must be kept: all admins + any --keep e-mail.
  const profiles = await d.collection('users').get();
  const profileByUid = new Map(profiles.docs.map((x) => [x.id, x.data()]));
  const adminUids = new Set(profiles.docs.filter((x) => x.data().userType === 'admin').map((x) => x.id));
  if (adminUids.size === 0) {
    console.error('No administrator found. Stopping, so nothing is deleted by mistake.');
    console.error('Create one first: npm run create-admin -- <email> <password> "<name>"');
    process.exit(1);
  }
  const logins = await allLogins();
  const emailByUid = new Map(logins.map((u) => [u.uid, (u.email || '').toLowerCase()]));
  const keep = new Set(adminUids);
  for (const [uid, email] of emailByUid) if (keepEmails.has(email)) keep.add(uid);

  // 2) Everyone else (logins, profiles, or both) will be deleted.
  const everyone = new Set([...emailByUid.keys(), ...profileByUid.keys()]);
  const targets = [...everyone].filter((uid) => !keep.has(uid));

  console.log(`\nKeeping ${keep.size} account(s):`);
  for (const uid of keep) console.log(`  KEEP    ${emailByUid.get(uid) || uid}  (${profileByUid.get(uid)?.userType || 'login only'})`);
  console.log(`\nTo delete: ${targets.length} account(s)`);
  for (const uid of targets) {
    const p = profileByUid.get(uid);
    console.log(`  DELETE  ${emailByUid.get(uid) || p?.email || uid}  (${p ? p.userType : 'login only, no profile'})`);
  }

  if (!YES) {
    console.log('\nDRY RUN - nothing was deleted. Run again with  --yes  to delete.');
    return;
  }

  // 3) Delete.
  let done = 0;
  for (const uid of targets) {
    try {
      await deleteByPatient('blood_requests', uid);
      await deleteByPatient('request_documents', uid);
      await deleteByPatient('blood_request_verifications', uid);
      await users.deleteUserEverywhere(uid); // profile, private data, CNIC lock, notifications, login
      done += 1;
      console.log(`  deleted ${emailByUid.get(uid) || uid}`);
    } catch (e) {
      console.error(`  FAILED  ${emailByUid.get(uid) || uid}: ${e.message}`);
    }
  }

  // 4) Leftovers: one-time codes and CNIC locks that belong to nobody who is kept.
  const codes = await d.collection('otp_codes').get();
  await Promise.all(codes.docs.map((x) => x.ref.delete()));
  const locks = await d.collection('cnic_index').get();
  const stale = locks.docs.filter((x) => !keep.has(x.data().uid));
  await Promise.all(stale.map((x) => x.ref.delete()));

  console.log(`\nDone. ${done}/${targets.length} account(s) deleted, ${codes.size} old code(s) and ${stale.length} CNIC lock(s) cleared.`);
  console.log('Those e-mails and CNICs can sign up again now.');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
