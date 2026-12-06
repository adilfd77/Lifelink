# LifeLink Backend

REST API for the LifeLink FYP, built with the technologies in the proposal:
**Node.js + Express.js**, **Firebase Authentication**, **Cloud Firestore**,
**Firebase Cloud Messaging**. This semester's scope: authentication, donors,
eligibility, matching, blood requests, SOS and notifications. No demo or seed data: the database starts empty.

## 1. Set up (once)
1. Firebase console: create a project, enable **Authentication > Email/Password**,
   create a **Firestore** database, and download a service-account key
   (Project settings > Service accounts > Generate new private key) as
   `serviceAccountKey.json` in this folder.
2. `copy .env.example .env` and fill in `FIREBASE_PROJECT_ID`, `OTP_SECRET`
   (generate with the command inside the file) and the `SMTP_*` settings
   (any SMTP account, e.g. a Gmail app password, delivers the one-time codes).
3. Install and publish the database rules and indexes:
   ```bash
   npm install
   npm i -g firebase-tools
   firebase login
   copy .firebaserc.example .firebaserc   # put your project id inside
   firebase deploy --only firestore
   ```
4. Run: `npm run dev` (or `npm start`). Check `http://localhost:3000/health`.

## 2. Architecture
```
src/
  server.js, app.js            start-up, middleware, route mounting, error format
  config/firebase.js           Admin SDK (Auth, Firestore, Messaging)
  middleware/auth.js           ID-token check, verified e-mail, role
  routes/                      HTTP layer (validation + permissions)
  services/                    users, notify (Firestore + FCM), otp, mailer
  domain/                      pure rules: blood compatibility, eligibility, matching
firestore.rules, firestore.indexes.json
```
Errors always look like `{ "error": { "code": "...", "message": "..." } }`.

### Firestore collections
| Collection | Content | Written by |
|---|---|---|
| `users/{uid}` | profile the app lists and streams | API (owner may edit a few fields) |
| `users_private/{uid}` | CNIC, declared conditions, FCM tokens | API only (owner can read) |
| `cnic_index/{13 digits}` | CNIC uniqueness lock | API only |
| `blood_requests/{id}` | requests and SOS | API (donor writes only `donorLocation` for live tracking) |
| `notifications/{id}` | in-app notifications (also pushed by FCM) | API (owner marks `read`) |
| `otp_codes/{id}` | hashed one-time codes | API only |

## 3. Endpoints
Protected routes need `Authorization: Bearer <Firebase ID token>` and a verified account.

| Method and path | Who | Purpose |
|---|---|---|
| `POST /api/auth/otp/request` `{email, purpose}` | public | E-mail a 6-digit code. purpose: `verify`, `login`, `reset` |
| `POST /api/auth/otp/verify` `{email, purpose, code}` | public | `verify` marks the account verified; `login` returns `customToken`; `reset` returns `resetToken` |
| `POST /api/auth/password/reset` `{email, resetToken, newPassword}` | public | Set a new password |
| `POST /api/users/register` | signed in | Create the profile (CNIC unique, role donor/patient) |
| `GET /api/users/me` | signed in | Profile + CNIC + conditions |
| `PATCH /api/users/me` | user | Edit name, phone, city, blood group, availability |
| `POST/DELETE /api/users/me/fcm-token` | user | Register / remove a push token |
| `DELETE /api/users/me` | user | Delete account and data |
| `POST /api/donors/eligibility` | donor | Server-side eligibility decision (90-day rule etc.) |
| `GET /api/donors/match?bloodGroup=&city=` | user | Ranked compatible donors |
| `POST /api/requests`, `POST /api/requests/sos` | patient | Create request / SOS, alerts compatible donors of the city |
| `POST /api/requests/:id/accept`, `/decline` | donor | Respond (compatibility, eligibility, rest period enforced) |
| `POST /api/requests/:id/fulfill` | patient or accepted donor | Close request, start donors' 90-day rest |
| `GET /api/notifications`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/read` | user | Notification centre |

## 4. Security design
* Every protected call verifies the Firebase ID token, then loads the profile:
  wrong roles are rejected centrally.
* CNIC uniqueness is a Firestore transaction on `cnic_index`.
* One-time codes are hashed with a server secret, expire in 10 minutes, allow
  5 attempts and 1 e-mail per minute; the request endpoint never reveals
  whether an account exists. Public auth routes are rate limited.
* Eligibility and donor matching are decided on the server; the app only
  submits answers.
* Firestore rules block client writes to everything except the few owner
  fields and live-tracking location.

## 5. Connecting the Flutter app (next step)
The app talks to one switch (`lib/core/backend/app_backend.dart`) and one HTTP
gateway (`api_client.dart`). To go live:
1. `pubspec.yaml`: add `firebase_core`, `firebase_auth`, `cloud_firestore`,
   `firebase_messaging`, `http`; run `flutterfire configure`.
2. `app_backend.dart`: export `firebase_auth` and `cloud_firestore` instead of
   `local_backend.dart`; call `Firebase.initializeApp` in `main.dart`; remove `LocalStore`.
3. Replace `api_client.dart` with `docs/flutter_api_client.dart` (set
   `--dart-define=API_BASE_URL=https://your-server`).
4. `AuthService`: OTP calls go to `/api/auth/otp/*` through `PublicApi`; after
   `verify` call `user.getIdToken(true)`; `login` uses `signInWithCustomToken`;
   `reset` uses `/api/auth/password/reset`. Set `showOtpOnScreen = false`.
5. The patient home must read conditions from `users_private/{uid}` (the
   rules keep them out of the public profile).
Reads (live lists, notifications, tracking) stay as Firestore streams.

## 6. Left for next semester
Blood bank tracking, transfusion plans / disease scheduling, the AI shortage
forecast and the admin dashboard have **no backend yet**. In the app they show
"Coming soon" and use the local prototype only. Their rules and endpoints will
be added in the next semester.
