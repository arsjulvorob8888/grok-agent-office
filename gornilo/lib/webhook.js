// Будит внешний мозг. Секреты не пишутся в журнал и не возвращаются наружу.
// Подпись как у Stripe: ключ HMAC — сама строка секрета, без hex-декодирования.

const crypto = require('crypto');

const DEBOUNCE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function webhookConfig(env = process.env, options = {}) {
  const urlRaw = options.webhookUrl !== undefined ? options.webhookUrl : env.BRAIN_WEBHOOK_URL;
  const bearerRaw = options.webhookSecret !== undefined ? options.webhookSecret : env.BRAIN_WEBHOOK_SECRET;
  const signingRaw = options.webhookSigningSecret !== undefined
    ? options.webhookSigningSecret
    : env.BRAIN_WEBHOOK_SIGNING_SECRET;
  const url = text(urlRaw);
  const bearer = text(bearerRaw);
  const signingSecret = text(signingRaw);
  let parsed = null;
  try { parsed = url ? new URL(url) : null; } catch (_) { parsed = null; }
  const https = Boolean(parsed && parsed.protocol === 'https:');
  let mode = '';
  if (https && signingSecret) mode = 'signature';
  else if (https && bearer) mode = 'bearer';
  return {
    configured: Boolean(mode),
    mode,
    url: mode ? parsed.href : '',
    secret: mode === 'bearer' ? bearer : '',
    signingSecret: mode === 'signature' ? signingSecret : '',
    debounceMs: DEBOUNCE_MS,
  };
}

function signatureHeader(secret, timestamp, body) {
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

async function postWebhook({ url, secret, signingSecret, mode, payload, fetchImpl, timeoutMs = TIMEOUT_MS }) {
  const body = JSON.stringify(payload);
  const fetchFn = fetchImpl || fetch;
  const timestamp = Math.floor(Date.now() / 1000);
  const headers = { 'Content-Type': 'application/json' };
  if (mode === 'signature') {
    headers['X-Gornilo-Signature'] = signatureHeader(signingSecret, timestamp, body);
  } else {
    headers.Authorization = `Bearer ${secret}`;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        redirect: 'manual',
        headers,
        body,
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
  signatureHeader,
  postWebhook,
};
