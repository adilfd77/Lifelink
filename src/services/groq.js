const { ApiError } = require('../errors');
const { buildSystemText } = require('./gemini');

const URL = 'https://api.groq.com/openai/v1/chat/completions';
const ATTEMPT_MS = 15000; // one model gets 15 s (Groq normally answers in 1-2 s)
const TOTAL_MS = 30000;

/**
 * Models to try, in order. The two Llama models are "Enterprise" only (404 for normal keys),
 * so the defaults are the GPT-OSS models that every account can use.
 */
function modelList() {
  const main = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
  const extra = (process.env.GROQ_FALLBACK_MODELS || 'openai/gpt-oss-20b')
    .split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set([main, ...extra])];
}

/** If every configured model is missing, ask Groq which models this key can really use. */
let discovered = null;
async function discoverModels(key, skip) {
  if (!discovered || Date.now() - discovered.at > 3600000) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(8000),
      });
      const ids = res.ok ? ((await res.json()).data || []).map((m) => m.id) : [];
      const bad = /whisper|guard|safeguard|orpheus|tts|compound|embed/i;
      const prefer = (id) => (id.startsWith('openai/gpt-oss') ? 0 : /llama|qwen/i.test(id) ? 1 : 2);
      discovered = { at: Date.now(), ids: ids.filter((id) => !bad.test(id)).sort((x, y) => prefer(x) - prefer(y)) };
    } catch (_) {
      discovered = { at: Date.now(), ids: [] };
    }
  }
  return discovered.ids.filter((id) => !skip.includes(id)).slice(0, 2);
}

async function post(model, key, body) {
  try {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        ...body,
        model,
        // GPT-OSS are reasoning models: keep thinking short and do not return it.
        ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false } : {}),
      }),
      signal: AbortSignal.timeout(ATTEMPT_MS),
    });
    return { res };
  } catch (e) {
    console.error(`Groq ${model}: no answer (${e.name}: ${e.message}${e.cause ? ' / ' + (e.cause.code || e.cause.message) : ''})`);
    return { error: e };
  }
}

/** history: [{role:'user'|'model', text}], last item is the new user message. */
async function askGroq({ history, facts }) {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new ApiError(503, 'The AI assistant is not configured on the server yet.', 'ai-not-configured');

  const body = {
    messages: [
      { role: 'system', content: buildSystemText(facts || {}) },
      ...history.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text })),
    ],
    temperature: 0.3,
    max_completion_tokens: 1200, // gpt-oss thinks first; leave room for the answer
  };

  const started = Date.now();
  let timedOut = false;
  let lastStatus = 0;
  const tried = [];
  const queue = modelList();
  for (let i = 0; i < queue.length; i += 1) {
    const model = queue[i];
    if (Date.now() - started > TOTAL_MS) break;
    tried.push(model);
    const r = await post(model, key, body);
    if (r.error) { timedOut = true; continue; }
    const res = r.res;
    lastStatus = res.status;

    if (res.status === 401 || res.status === 403) {
      console.error('Groq rejected the API key:', res.status, (await res.text()).slice(0, 200));
      throw new ApiError(503, 'The AI assistant is not configured correctly on the server.', 'ai-not-configured');
    }
    if (res.status === 429) throw new ApiError(429, 'The AI assistant is busy right now. Try again in a minute.', 'ai-quota');
    if (res.status === 404 || res.status === 400) {
      console.error(`Groq model "${model}" problem (${res.status}):`, (await res.text()).slice(0, 200), '- trying the next one');
      if (i === queue.length - 1 && !queue.discovered) {
        queue.discovered = true;
        queue.push(...(await discoverModels(key, tried)));
        console.error('Groq: models available to this key ->', queue.slice(tried.length).join(', ') || 'none');
      }
      continue;
    }
    if (res.status >= 500) {
      console.error(`Groq ${model} is overloaded (${res.status}) - trying the next one`);
      continue;
    }
    if (!res.ok) {
      console.error(`Groq ${model} error`, res.status, (await res.text()).slice(0, 300));
      throw new ApiError(502, 'The AI assistant is unavailable right now.', 'ai-unavailable');
    }
    const data = await res.json();
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!text) {
      console.error('Groq returned no text:', data?.choices?.[0]?.finish_reason || 'empty');
      throw new ApiError(502, 'I could not answer that. Please rephrase your question.', 'ai-empty');
    }
    console.log(`Groq ${model} answered in ${Date.now() - started} ms`);
    return text;
  }
  console.error('No Groq model worked, last status', lastStatus, 'timedOut', timedOut, 'models', tried.join(','));
  if (timedOut) throw new ApiError(504, 'The AI assistant did not respond in time. Please try again.', 'ai-timeout');
  throw new ApiError(503, 'The AI model is not available. Update GROQ_MODEL on the server.', 'ai-model');
}

module.exports = { askGroq, modelList };
