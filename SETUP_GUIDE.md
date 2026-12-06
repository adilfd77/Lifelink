# LifeLink - Setup, Run and 24/7 Guide (Windows commands)

## 0. What was checked and changed
Checked: every Node file (syntax + server boot test: `/health`, auth guard and
validation answer correctly), and every Dart file (syntax, imports, class/member
references, app-vs-Firestore-rules access).

Fixed
1. **Secrets in the zip**: `.env.example` held your real Gmail app password and OTP
   secret, and `serviceAccountKey.json` was inside the zip. Removed; see section 1.
2. **Sign-up bug**: if the e-mail code failed to send (e.g. SMTP not configured), the app
   deleted the new login but the profile + CNIC stayed in Firestore, so the CNIC was
   "already taken" forever. Now the profile is kept and the OTP screen's Resend works.
3. **Wrong backend URL on Windows/iOS**: the app used `10.0.2.2` everywhere except web.
   Now only Android uses it; Chrome/Windows/iOS simulator use `localhost`.
4. **Backend robustness**: server binds `0.0.0.0`, logs unhandled errors, shuts down
   cleanly, clear error if the service-account file is missing, and credentials can come
   from `FIREBASE_SERVICE_ACCOUNT_B64` (needed for cloud hosting).
5. Added `ecosystem.config.js` (pm2), `Dockerfile`, `start-backend.bat`.
6. Removed junk: `node_modules`, `local.properties` (your PC paths), build leftovers.
   Stale docs (README, test guide) corrected.

Not changed / things to know
* Transfusion plan, blood banks, shortage AI and admin screens are "Coming soon" by
  design; they have no Firestore rules yet, so they would be denied if enabled.
* The backend sends push notifications (FCM) but the app does not register a device
  token yet; in-app notifications (live from Firestore) work.
* I could not run `flutter analyze` / `flutter build` here (no Flutter SDK). Run them
  once on your PC (section 3).

## 1. SECURITY FIRST (do this now)
Your Gmail app password, OTP secret and Firebase service-account key were in files
that may have been shared. Rotate them:
1. Google Account > Security > App passwords: delete the old one, create a new one.
2. Firebase console > Project settings > Service accounts > Generate new private key
   (then delete the old key under Google Cloud > IAM > Service accounts > Keys).
3. New OTP secret:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
4. Never upload `.env` or `serviceAccountKey.json` to GitHub or send them in zips.

## 2. Backend setup (one time)
Install Node.js 20 LTS (nodejs.org), then in `lifelink_backend`:
```powershell
copy .env.example .env
notepad .env            # fill FIREBASE_PROJECT_ID, OTP_SECRET, SMTP_USER, SMTP_PASS, MAIL_FROM
```
Put the new `serviceAccountKey.json` in the same folder, then:
```powershell
npm install
npm i -g firebase-tools
firebase login
copy .firebaserc.example .firebaserc     # put your project id inside
firebase deploy --only firestore         # rules + indexes
npm start
```
Firebase console: Authentication > Sign-in method > enable **Email/Password**;
Firestore Database > create database.
Test: open http://localhost:3000/health -> `{"status":"ok"}`.

## 3. Frontend setup (one time)
Install Flutter, Android Studio (SDK + emulator), VS Code optional. In `lifelink_frontend`:
```powershell
flutter doctor
flutter clean
flutter pub get
dart pub global activate flutterfire_cli
flutterfire configure          # SAME Firebase project; overwrites lib/firebase_options.dart
flutter analyze
flutter test
```
Run:
| Target | Command |
|---|---|
| Android emulator | `flutter run` |
| Chrome | `flutter run -d chrome` |
| Real phone (same Wi-Fi) | `flutter run --dart-define=API_BASE_URL=http://<PC-IP>:3000` |
| 24/7 server | `flutter run --dart-define=API_BASE_URL=https://your-api-url` |

Real phone: find the PC IP with `ipconfig` (IPv4) and allow the port once:
`netsh advfirewall firewall add rule name="LifeLink API" dir=in action=allow protocol=TCP localport=3000`
Open `http://<PC-IP>:3000/health` in the phone browser first.

If Gradle fails with a Kotlin/AGP error (`kotlin` unresolved or plugin conflict): in
`android/gradle.properties` remove the line `android.builtInKotlin=false`, or add
`id("org.jetbrains.kotlin.android")` to the `plugins {}` block of `android/app/build.gradle.kts`
(and remove the `kotlin { }` block if you remove the plugin). Try one, then `flutter clean`.

## 4. Daily order
1. Backend running. 2. `flutter run`. 3. Sign up, enter the e-mailed code, test.

## 5. Running the backend 24/7 (so you never start it by hand)
Pick by situation:

| Option | Cost | 24/7? | Best for |
|---|---|---|---|
| A. Cloud host (Render / Railway / Fly.io / Google Cloud Run) | free tier or low | yes (see notes) | Final demo, easiest |
| B. VPS + pm2 (Oracle Cloud free tier, DigitalOcean, Hetzner...) | free to low | yes | Full control |
| C. Your own PC + auto-start + tunnel | free | only while PC is on | Viva/demo from your laptop |
| D. Docker anywhere | - | yes | If you know Docker |

Check each provider's current free-tier limits; they change.

### A. Cloud host (recommended for the FYP)
Render example (Railway is similar):
1. Push `lifelink_backend` to a **private** GitHub repo (`.gitignore` already blocks secrets).
2. Render > New Web Service > connect repo. Build: `npm install`. Start: `npm start`.
3. Environment variables: copy everything from `.env`, but instead of the key file set
   `FIREBASE_SERVICE_ACCOUNT_B64` (PowerShell:
   `[Convert]::ToBase64String([IO.File]::ReadAllBytes("serviceAccountKey.json"))`). Remove
   `FIREBASE_SERVICE_ACCOUNT_PATH`.
4. Deploy; you get `https://lifelink-xxxx.onrender.com`. Test `/health`.
5. Free web services may **sleep after idle time** (first request slow). Fix: a free
   UptimeRobot monitor hitting `/health` every 5 minutes, or a paid always-on plan.
6. Use that URL in the app: `--dart-define=API_BASE_URL=https://lifelink-xxxx.onrender.com`.

Google Cloud Run suits you since you already use Firebase/Google: deploy the included
`Dockerfile`; on Cloud Run the service account is automatic, so no key file is needed
(needs a billing account; set min instances = 1 to avoid cold starts).

### B. VPS + pm2 (Ubuntu)
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs
git clone <your-private-repo> && cd lifelink_backend
npm ci --omit=dev
nano .env                       # fill it; upload serviceAccountKey.json with scp
sudo npm i -g pm2
pm2 start ecosystem.config.js
pm2 save && pm2 startup         # run the command it prints: auto-start after reboot
```
HTTPS: install Nginx + Certbot (needs a domain; a free DuckDNS name works), proxy
`https://yourname.duckdns.org` -> `localhost:3000`. Useful: `pm2 logs`, `pm2 restart lifelink-api`.

### C. Your PC (good for demo day)
Auto-start + auto-restart:
1. Win+R > `shell:startup` > put a shortcut to `start-backend.bat` there (starts at login), or
2. Task Scheduler > Create Task > Trigger "At log on" > Action: start `start-backend.bat`.
Turn off sleep: Settings > Power > Sleep = Never.
Public URL without port forwarding: Cloudflare Tunnel
(`cloudflared tunnel --url http://localhost:3000` gives a temporary https URL) or ngrok
(`ngrok http 3000`). Temporary URLs change; set the new one with `--dart-define`.

### D. Docker
```bash
docker build -t lifelink-api .
docker run -d --restart unless-stopped -p 3000:3000 --env-file .env lifelink-api
```
(Use `FIREBASE_SERVICE_ACCOUNT_B64` in the env file; the key file is not in the image.)

### Which one?
Marks/demo: **A (Render + UptimeRobot)** or **C (PC + Cloudflare Tunnel)**.
Real long-term use: **B or Cloud Run**. For a published app use HTTPS only.

## 6. Troubleshooting
| Message | Fix |
|---|---|
| Firebase is not configured yet | `flutterfire configure` |
| Cannot reach the server | backend off, wrong `API_BASE_URL`, different Wi-Fi, firewall |
| e-mail service is not configured | fill `SMTP_*`, restart backend |
| Service-account file not found | put `serviceAccountKey.json` next to `package.json` or use `_B64` |
| The query requires an index | `firebase deploy --only firestore` |
| permission-denied | rules not deployed or e-mail not verified |
| Gmail login fails | use an App password (2-Step Verification must be on) |
