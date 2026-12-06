/**
 * Creates (or repairs) an administrator account. Admins can NOT register from
 * the app, so nobody can make themselves an admin.
 *
 *   npm run create-admin -- admin@example.com "StrongPass123" "Admin Name"
 *
 * Use a REAL inbox for the e-mail: admin login also asks for the e-mailed code.
 */
require('dotenv').config();
const { init, auth, db } = require('../src/config/firebase');

async function main() {
  const [email, password, ...nameParts] = process.argv.slice(2);
  const name = nameParts.join(' ').trim() || 'Administrator';
  if (!email || !/^\S+@\S+\.\S+$/.test(email) || !password || password.length < 8) {
    console.error('Usage: npm run create-admin -- <email> <password (8+ chars)> [full name]');
    process.exit(1);
  }
  init();
  let user;
  try {
    user = await auth().getUserByEmail(email);
    await auth().updateUser(user.uid, { password, emailVerified: true, disabled: false, displayName: name });
    console.log('Existing login found, password updated.');
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
    user = await auth().createUser({ email, password, displayName: name, emailVerified: true });
    console.log('Login created.');
  }
  const ref = db().collection('users').doc(user.uid);
  const existing = await ref.get();
  if (existing.exists && existing.data().userType !== 'admin') {
    console.error(`${email} already belongs to a ${existing.data().userType}. Use a different e-mail for the admin.`);
    process.exit(1);
  }
  await ref.set({
    uid: user.uid,
    fullName: name,
    email: email.toLowerCase(),
    userType: 'admin',
    isActive: true,
    createdAt: existing.exists ? existing.data().createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }, { merge: true });
  console.log(`Admin ready: ${email}\nSign in from the app with this e-mail and password.`);
  process.exit(0);
}

main().catch((e) => {
  console.error('Failed:', e.message);
  process.exit(1);
});
