const { ApiError } = require('../errors');
const { db, auth } = require('../config/firebase');

const cnicKey = (cnic) => String(cnic).replace(/\D/g, '');

/**
 * Firestore layout
 *   users/{uid}            profile the app reads (no CNIC, no conditions)
 *   users_private/{uid}    CNIC, declared conditions, FCM tokens (owner read only)
 *   cnic_index/{13 digits} uniqueness lock for CNICs
 */
async function getUser(uid) {
  const s = await db().collection('users').doc(uid).get();
  return s.exists ? s.data() : null;
}

async function getPrivate(uid) {
  const s = await db().collection('users_private').doc(uid).get();
  return s.exists ? s.data() : null;
}

async function registerUser(uid, pub, priv) {
  const d = db();
  const userRef = d.collection('users').doc(uid);
  const privRef = d.collection('users_private').doc(uid);
  const idxRef = d.collection('cnic_index').doc(cnicKey(priv.cnic));
  await d.runTransaction(async (tx) => {
    const [u, i] = await Promise.all([tx.get(userRef), tx.get(idxRef)]);
    if (u.exists) throw new ApiError(409, 'Profile already exists.', 'profile-exists');
    if (i.exists) throw new ApiError(409, 'An account with this CNIC already exists.', 'cnic-taken');
    tx.set(userRef, pub);
    tx.set(privRef, priv);
    tx.set(idxRef, { uid, createdAt: pub.createdAt });
  });
}

/** Removes every record that belongs to the user (Firestore + the login). */
async function deleteUserEverywhere(uid, { deleteLogin = true } = {}) {
  const d = db();
  const priv = await getPrivate(uid);
  await d.recursiveDelete(d.collection('users').doc(uid));
  await d.collection('users_private').doc(uid).delete();
  if (priv && priv.cnic) await d.collection('cnic_index').doc(cnicKey(priv.cnic)).delete();
  for (const name of ['request_documents', 'blood_request_verifications']) {
    const own = await d.collection(name).where('patientId', '==', uid).get();
    await Promise.all(own.docs.map((x) => x.ref.delete()));
  }
  const notes = await d.collection('notifications').where('userId', '==', uid).get();
  await Promise.all(notes.docs.map((n) => n.ref.delete()));
  if (deleteLogin) {
    try {
      await auth().deleteUser(uid);
    } catch (e) {
      if (e.code !== 'auth/user-not-found') throw e;
    }
  }
}

async function listDonors() {
  const snap = await db().collection('users').where('userType', '==', 'donor').get();
  return snap.docs.map((x) => x.data());
}

module.exports = { getUser, getPrivate, registerUser, deleteUserEverywhere, listDonors };
