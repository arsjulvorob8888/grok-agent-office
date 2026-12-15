// Будит внешний мозг. Секрет не пишется в журнал и не возвращается наружу.

const DEBOUNCE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;

function webhookConfig(env = process.env, options = {}) {
  const urlRaw = options.webhookUrl !== undefined ? options.webhookUrl : env.BRAIN_WEBHOOK_URL;
  const secretRaw = options.webhookSecret !== undefined ? options.webhookSecret : env.BRAIN_WEBHOOK_SECRET;
  const url = typeof urlRaw === 'string' ? urlRaw.trim() : '';
  const secret = typeof secretRaw === 'string' ? secretRaw.trim() : '';
  let parsed = null;
  try { parsed = url ? new URL(url) : null; } catch (_) { parsed = null; }
  const configured = Boolean(parsed && parsed.protocol === 'https:' && secret);
  return {
    configured,
    url: configured ? parsed.href : '',
    secret: configured ? secret : '',
    debounceMs: DEBOUNCE_MS,
  };
}

async function postWebhook({ url, secret, body, fetchImpl, timeoutMs = TIMEOUT_MS }) {
  const fetchFn = fetchImpl || fetch;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 200 && response.status < 300) return true;
    } catch (_) { /* повтор без текста ошибки: в нём может оказаться адрес */ }
  }
  return false;
}

module.exports = {
  DEBOUNCE_MS,
  webhookConfig,
  postWebhook,
};
