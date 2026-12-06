const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

let ready = false;

/** Loads the service-account credentials from base64 env, or from a file. */
function loadServiceAccount() {
  const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64;
  if (b64) return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  const keyPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  if (!keyPath) return null;
  const full = path.resolve(keyPath);
  if (!fs.existsSync(full)) {
    throw new Error(
      `Service-account file not found: ${full}\n` +
      'Download it from Firebase console > Project settings > Service accounts, ' +
      'or set FIREBASE_SERVICE_ACCOUNT_B64.'
    );
  }
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

/** Initialises the Firebase Admin SDK once (Auth, Firestore, Cloud Messaging). */
function init() {
  if (ready) return admin;
  const account = loadServiceAccount();
  admin.initializeApp({
    projectId: process.env.FIREBASE_PROJECT_ID || undefined,
    credential: account ? admin.credential.cert(account) : admin.credential.applicationDefault(),
  });
  admin.firestore().settings({ ignoreUndefinedProperties: true });
  ready = true;
  return admin;
}

module.exports = {
  init,
  admin,
  db: () => admin.firestore(),
  auth: () => admin.auth(),
  messaging: () => admin.messaging(),
};
