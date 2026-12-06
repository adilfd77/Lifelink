const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

let ready = false;

/** Accepts the service account as raw JSON OR as base64 of that JSON. */
function parseServiceAccount(value) {
  const v = String(value).trim().replace(/^["']|["']$/g, '');
  let json;
  if (v.startsWith('{')) {
    json = v; // raw JSON pasted directly
  } else {
    json = Buffer.from(v.replace(/\s+/g, ''), 'base64').toString('utf8');
  }
  let account;
  try {
    account = JSON.parse(json);
  } catch (_) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_B64 is not valid. It must be the base64 text of ' +
      'serviceAccountKey.json (it starts with "ew" or "eyJ") or the raw JSON.'
    );
  }
  if (typeof account.private_key === 'string') {
    // Some hosts turn the "\n" in the key into real text; normalise it.
    account.private_key = account.private_key.replace(/\\n/g, '\n');
  }
  return account;
}

/** Loads the service-account credentials from env (Render), or from a file (your PC). */
function loadServiceAccount() {
  const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64;
  if (b64 && b64.trim()) return parseServiceAccount(b64);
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
