// Quick check that your Gemini key + model work:  npm run test-gemini
require('dotenv').config();
const { askGemini, modelList } = require('../src/services/gemini');

askGemini({
  history: [{ role: 'user', text: 'Can O- donate to A+?' }],
  facts: { userType: 'donor', bloodGroup: 'O-' },
})
  .then((t) => { console.log('Models tried:', modelList().join(', ')); console.log('Reply:\n' + t); process.exit(0); })
  .catch((e) => { console.error('FAILED:', e.status, e.code, e.message); process.exit(1); });
