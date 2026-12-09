/**
 * Quick check of your Gemini setup from your own PC (uses .env):
 *   npm run test-gemini
 * Prints which models are configured, how long each answer takes, and any error.
 */
require('dotenv').config();
const { askGemini, modelList } = require('../src/services/gemini');

(async () => {
  console.log('Key set:', Boolean(process.env.GEMINI_API_KEY));
  console.log('Models :', modelList().join(', '));
  const t = Date.now();
  try {
    const text = await askGemini({
      history: [{ role: 'user', text: 'Which blood groups can O- donate to? Answer in one line.' }],
      facts: { userType: 'donor', city: 'Faisalabad' },
    });
    console.log(`\nOK in ${Date.now() - t} ms:\n${text}`);
  } catch (e) {
    console.error(`\nFAILED after ${Date.now() - t} ms: [${e.code || e.status}] ${e.message}`);
    process.exit(1);
  }
})();
