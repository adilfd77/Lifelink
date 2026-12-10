const { askGemini } = require('./gemini');
const { askGroq } = require('./groq');

/**
 * Picks the AI provider for the chatbot.
 *   GROQ_API_KEY set   -> Groq (fast). If it is down and a Gemini key also exists, Gemini is the backup.
 *   only GEMINI_API_KEY -> Gemini.
 * Force one with AI_PROVIDER=groq or AI_PROVIDER=gemini.
 */
async function askAssistant(args) {
  const forced = (process.env.AI_PROVIDER || '').toLowerCase();
  const useGroq = forced === 'groq' || (forced !== 'gemini' && Boolean(process.env.GROQ_API_KEY));
  if (!useGroq) return askGemini(args);
  try {
    return await askGroq(args);
  } catch (e) {
    const retryable = ['ai-timeout', 'ai-unavailable', 'ai-model'].includes(e.code);
    if (retryable && process.env.GEMINI_API_KEY && forced !== 'groq') {
      console.error(`Groq failed (${e.code}), trying Gemini instead`);
      return askGemini(args);
    }
    throw e;
  }
}

module.exports = { askAssistant };
