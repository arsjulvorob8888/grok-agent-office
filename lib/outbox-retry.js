'use strict';

// Политика повтора очереди: пауза, предел, захват в памяти, счётчики здоровья.
// Секретов здесь нет.

const DEFAULT_MAX = 5;
const DEFAULT_BASE_MS = 30 * 1000;

function limits(env = process.env) {
  const max = Number(env && env.OUTBOX_RETRY_MAX);
  const base = Number(env && env.OUTBOX_RETRY_BASE_MS);
  return {
    maxAttempts: Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX,
    baseMs: Number.isFinite(base) && base >= 0 ? base : DEFAULT_BASE_MS,
  };
}

function attemptsOf(item) {
  const n = Number(item && item.attempts);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function exhausted(item, env = process.env) {
  return attemptsOf(item) >= limits(env).maxAttempts;
}

function deliveredCode(task) {
  const code = Number(task && task.forwardStatus);
  return Number.isInteger(code) && code >= 200 && code < 300;
}

function closedTask(task) {
  if (!task) return true;
  if (task.orderStatus === 'done' || task.orderStatus === 'failed' || task.orderStatus === 'cancelled') return true;
  if (task.status === 'выполнена') return true;
  return false;
}

function nextRetryAt(item, env = process.env) {
  if (!item || item.status === 'delivered' || item.status === 'sending') return null;
  if (item.status && item.status !== 'queued') return null;
  const attempts = attemptsOf(item);
  if (attempts <= 0 || exhausted(item, env)) return null;
  const base = Date.parse(item.lastAttemptAt || '');
  if (!Number.isFinite(base)) return null;
  const delay = limits(env).baseMs * (2 ** (attempts - 1));
  return new Date(base + delay).toISOString();
}

function dueOnTimer(item, now = Date.now(), env = process.env) {
  if (!item || item.status !== 'queued') return false;
  if (exhausted(item, env)) return false;
  if (attemptsOf(item) <= 0) return true;
  const next = nextRetryAt(item, env);
  return next != null && Date.parse(next) <= now;
}

function claimMemory(item, env = process.env, force = false) {
  if (!item || item.status !== 'queued') return false;
  if (!force && exhausted(item, env)) return false;
  item.status = 'sending';
  return true;
}

function releaseClaim(item) {
  if (item && item.status === 'sending') item.status = 'queued';
}

const KEPT_STATUS = new Set(['delivered', 'sending', 'cancelled', 'paused']);

function storedOutboxStatus(status) {
  return KEPT_STATUS.has(status) ? status : 'queued';
}

function pauseSignal(body) {
  const raw = String(body || '').toLowerCase();
  if (!raw) return false;
  if (raw.includes('пауз') || raw.includes('отключ')) return true;
  return /\bpaus(?:e|ed|ing)\b/.test(raw) || /\bdisabled\b/.test(raw);
}

// 400 и 404 — постоянный отказ получателя. То же, если в теле не-2xx есть пауза или отключение.
function recipientPaused(status, body) {
  const code = Number(status);
  if (Number.isInteger(code) && code >= 200 && code < 300) return false;
  if (code === 400 || code === 404) return true;
  return pauseSignal(body);
}

// Постоянный отказ клиента. 408 и 429 ещё имеют смысл повторять.
function permanentClientError(status) {
  const code = Number(status);
  if (!Number.isInteger(code) || code < 400 || code > 499) return false;
  if (code === 408 || code === 429) return false;
  return true;
}

function classifyDeliveryFailure(status, body) {
  const paused = recipientPaused(status, body);
  return { paused, permanent: paused || permanentClientError(status) };
}

// Начало тела для журнала: без переводов строк, секретов и длиннее 200 символов.
function responseLogSnippet(text, secrets) {
  let raw = String(text || '');
  if (!raw) return '';
  raw = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  const hidden = [];
  for (const secret of secrets || []) {
    const value = String(secret || '').trim();
    if (value.length >= 6) hidden.push(value);
  }
  hidden.sort((a, b) => b.length - a.length);
  for (const secret of hidden) raw = raw.split(secret).join('[redacted]');
  raw = raw.replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]');
  raw = raw.replace(/\b(authorization|x-webhook-key|x-api-key|api[-_]?key)\b\s*[:=]\s*\S+/gi, '$1 [redacted]');
  const chars = Array.from(raw);
  if (chars.length > 200) raw = chars.slice(0, 200).join('');
  return raw;
}

function statusCodeOf(item) {
  const direct = Number(item && item.lastStatus);
  if (Number.isInteger(direct) && direct > 0) return direct;
  const match = String(item && item.lastError || '').match(/^HTTP\s+(\d+)\b/);
  return match ? Number(match[1]) : 0;
}

// Уже записанный постоянный отказ больше не уходит сам. 400 и 404 становятся paused.
function holdPermanentFailure(item, env = process.env) {
  if (!item || item.status !== 'queued') return false;
  const code = statusCodeOf(item);
  if (recipientPaused(code, '')) {
    item.status = 'paused';
    return true;
  }
  if (!permanentClientError(code)) return false;
  const max = limits(env).maxAttempts;
  if (attemptsOf(item) >= max) return false;
  item.attempts = max;
  return true;
}

function earliestNextRetry(items, env = process.env) {
  let best = null;
  for (const item of items || []) {
    const next = nextRetryAt(item, env);
    if (!next) continue;
    if (!best || next < best) best = next;
  }
  return best;
}

function healthCounts(items, env = process.env) {
  let queued = 0;
  let delivered = 0;
  let resent = 0;
  let errors = 0;
  for (const item of items || []) {
    if (!item) continue;
    if (item.status === 'delivered') {
      delivered += 1;
      if (attemptsOf(item) > 1) resent += 1;
      continue;
    }
    if (item.status === 'queued' || item.status === 'sending') {
      if (item.status === 'queued') queued += 1;
      if (item.lastError) errors += 1;
    }
  }
  return {
    queued,
    delivered,
    resent,
    errors,
    nextRetryAt: earliestNextRetry(items, env),
  };
}

function inferNeedId(task, needs) {
  if (!task) return null;
  if (task.needId) return task.needId;
  const text = String(task.text || '');
  const wrapped = text.match(/^Ответ Арсения на «([\s\S]*)»: /);
  if (!wrapped) return null;
  const what = wrapped[1];
  const need = (needs || []).find((item) => item && item.what === what);
  return need ? need.id : null;
}

// Недоставленные приказы без строки очереди встают в неё, включая «тест» и «проверка связи».
// С экрана такие реплики по-прежнему можно скрывать. Отменённый приказ сюда не возвращается.
function planBackfill(tasks, outbox, needs) {
  const have = new Set();
  for (const item of outbox || []) {
    if (item && item.taskId) have.add(item.taskId);
  }
  const cancelled = [];
  const missing = [];
  for (const task of tasks || []) {
    if (!task || !task.id || have.has(task.id)) continue;
    if (deliveredCode(task) || closedTask(task)) continue;
    missing.push({ task, needId: inferNeedId(task, needs) });
    have.add(task.id);
  }
  return { cancelled, missing };
}

// Уже отменённый приказ не остаётся «в очереди агента» и не держит delivery=queue.
// Его недоставленный outbox тоже гасится. Запись из базы не удаляется.
function applyCancelledFields(task) {
  if (!task || task.orderStatus !== 'cancelled') return false;
  let changed = false;
  if (task.status !== 'отменён') {
    task.status = 'отменён';
    changed = true;
  }
  if (task.delivery != null) {
    task.delivery = null;
    changed = true;
  }
  return changed;
}

const LEGACY_DELIVERED = new Set(['t-3', 't-4']);

// Старые t-3 и t-4 остаются в списке, но становятся доставленными.
// Повторный запуск ничего не меняет. Очередь со статусом delivered не уходит снова.
const PUTIN_SENT = 'отправлена Путину';
const AGENT_SENT = 'отправлена агенту';

function recordedRoute(task, outbox) {
  const own = task && task.sentRoute;
  if (own === 'agent' || own === 'putin' || own === 'env') return own;
  for (const item of outbox || []) {
    if (!item || item.taskId !== task.id) continue;
    if (item.route === 'agent' || item.route === 'putin' || item.route === 'env') return item.route;
  }
  return '';
}

// Прямая доставка владельца ошибочно помечена как отправка Путину.
// Меняется только этот признак. Записи, текст и очередь остаются.
function retargetDirectOwnerSource(tasks, outbox) {
  const changed = [];
  for (const task of tasks || []) {
    if (!task) continue;
    const from = task.fromAgentId;
    if (from && from !== 'owner') continue;
    if (recordedRoute(task, outbox) !== 'agent') continue;
    let touched = false;
    if (task.sentRoute !== 'agent') {
      task.sentRoute = 'agent';
      touched = true;
    }
    if (task.status === PUTIN_SENT) {
      task.status = AGENT_SENT;
      touched = true;
    }
    if (touched) changed.push(task);
  }
  return changed;
}

function settleLegacyDelivered(tasks, outbox) {
  const changedTasks = [];
  const changedOutbox = [];
  const list = Array.isArray(outbox) ? outbox : [];
  for (const task of tasks || []) {
    if (!task || !LEGACY_DELIVERED.has(String(task.id))) continue;
    let changed = false;
    const code = Number(task.forwardStatus);
    if (!(Number.isInteger(code) && code >= 200 && code < 300)) {
      task.forwardStatus = 200;
      changed = true;
    }
    if (task.outboxStatus !== 'delivered') {
      task.outboxStatus = 'delivered';
      changed = true;
    }
    if (task.deliveryLabel !== 'Доставлено') {
      task.deliveryLabel = 'Доставлено';
      changed = true;
    }
    if (changed) changedTasks.push(task);
    let item = list.find((entry) => entry && String(entry.taskId) === String(task.id));
    if (!item) {
      item = {
        id: `legacy-${task.id}`,
        taskId: task.id,
        agentId: task.agentId || task.agent || null,
        status: 'delivered',
        attempts: 1,
        at: task.createdAt || new Date().toISOString(),
        lastStatus: 200,
        payload: { taskId: task.id, type: 'owner_task', text: task.text || '' },
      };
      list.push(item);
      changedOutbox.push(item);
      continue;
    }
    if (item.status === 'delivered' || item.status === 'cancelled') continue;
    item.status = 'delivered';
    if (item.lastStatus == null) item.lastStatus = 200;
    changedOutbox.push(item);
  }
  return { tasks: changedTasks, outbox: changedOutbox };
}

function normalizeCancelledOrders(tasks, outbox) {
  const changedTasks = [];
  const changedOutbox = [];
  const ids = new Set();
  for (const task of tasks || []) {
    if (!task || task.orderStatus !== 'cancelled') continue;
    ids.add(task.id);
    if (applyCancelledFields(task)) changedTasks.push(task);
  }
  for (const item of outbox || []) {
    if (!item || !ids.has(item.taskId)) continue;
    if (item.status === 'delivered' || item.status === 'cancelled') continue;
    item.status = 'cancelled';
    changedOutbox.push(item);
  }
  return { tasks: changedTasks, outbox: changedOutbox };
}

module.exports = {
  limits,
  attemptsOf,
  exhausted,
  deliveredCode,
  closedTask,
  nextRetryAt,
  dueOnTimer,
  claimMemory,
  releaseClaim,
  storedOutboxStatus,
  recipientPaused,
  permanentClientError,
  classifyDeliveryFailure,
  responseLogSnippet,
  holdPermanentFailure,
  healthCounts,
  inferNeedId,
  planBackfill,
  applyCancelledFields,
  normalizeCancelledOrders,
  settleLegacyDelivered,
  retargetDirectOwnerSource,
};
