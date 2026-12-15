// OpenAI-совместимый chat completions. Без ключа сеть не вызывается.

function llmStatus(env = process.env) {
  const key = typeof env.LLM_API_KEY === 'string' && env.LLM_API_KEY.trim() !== '';
  const base = typeof env.LLM_BASE_URL === 'string' && env.LLM_BASE_URL.trim() !== '';
  const model = typeof env.LLM_MODEL === 'string' ? env.LLM_MODEL.trim() : '';
  const judgeModel = typeof env.LLM_JUDGE_MODEL === 'string' && env.LLM_JUDGE_MODEL.trim()
    ? env.LLM_JUDGE_MODEL.trim()
    : model;
  if (key && base && model) {
    return { configured: true, model, judgeModel, message: '' };
  }
  return {
    configured: false,
    model: null,
    judgeModel: null,
    message: 'нет ключа нейросети',
  };
}

function completionsUrl(base) {
  const clean = base.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return `${clean}/chat/completions`;
}

function maxTokens(env = process.env) {
  const raw = Number(env.LLM_MAX_TOKENS);
  if (Number.isFinite(raw) && raw >= 200 && raw <= 4000) return Math.floor(raw);
  return 800;
}

function maxCalls(env = process.env) {
  const raw = Number(env.LLM_MAX_CALLS_PER_CYCLE);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 30) return Math.floor(raw);
  return 6;
}

function parseJson(text) {
  const raw = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const start = raw.search(/[\[{]/);
  if (start < 0) throw new Error('нейросеть не вернула JSON');
  const sliced = raw.slice(start);
  try {
    return JSON.parse(sliced);
  } catch (_) {
    const end = Math.max(sliced.lastIndexOf(']'), sliced.lastIndexOf('}'));
    if (end <= 0) throw new Error('нейросеть не вернула JSON');
    return JSON.parse(sliced.slice(0, end + 1));
  }
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.ideas)) return value.ideas;
  if (value && Array.isArray(value.items)) return value.items;
  return [];
}

function createLlm(env = process.env) {
  const status = llmStatus(env);
  const tokens = maxTokens(env);
  return {
    ...status,
    async chat({ purpose, system, user, judge }) {
      if (!status.configured) {
        const error = new Error('нет ключа нейросети');
        error.code = 'NO_KEY';
        throw error;
      }
      const model = judge ? status.judgeModel : status.model;
      const response = await fetch(completionsUrl(env.LLM_BASE_URL), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.LLM_API_KEY.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: purpose === 'judge' ? 0.2 : 0.8,
          max_tokens: tokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: String(user || '').slice(0, 12000) },
          ],
        }),
        signal: AbortSignal.timeout(45000),
      });
      const body = await response.text();
      if (!response.ok) {
        throw new Error(`нейросеть ответила ${response.status}`);
      }
      const parsed = JSON.parse(body);
      const content = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message
        ? parsed.choices[0].message.content
        : '';
      if (!content) throw new Error('пустой ответ нейросети');
      return content;
    },
  };
}

module.exports = {
  llmStatus,
  completionsUrl,
  maxTokens,
  maxCalls,
  parseJson,
  asList,
  createLlm,
};
