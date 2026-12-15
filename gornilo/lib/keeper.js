// Пока хозяин не выключит Горнило, сервер сам будит тот же вебхук, что и кнопка цикла.
// Следующий цикл стартует сразу после приёма результата. Одновременно идёт не больше одного.

const HANG_MS = 20 * 60 * 1000;
const ERROR_DELAY_MS = 60 * 1000;
const MAX_ERRORS = 3;
const STOP_TEXT = 'Горнило выключилось: три цикла подряд не удались.';

function pauseMs(settings) {
  const minutes = Number(settings && settings.pauseMinutes);
  if (!Number.isFinite(minutes)) return 0;
  return Math.max(0, Math.min(180, Math.round(minutes))) * 60 * 1000;
}

function mskDay(now) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));
}

function bumpCycleCount(draft, now) {
  const day = mskDay(now);
  if (draft.meta.cycleDay !== day) {
    draft.meta.cycleDay = day;
    draft.meta.cycleCount = 0;
  }
  draft.meta.cycleCount = (draft.meta.cycleCount || 0) + 1;
}

function scheduleAfterCycle(draft, now) {
  draft.meta.cycleErrors = 0;
  draft.meta.autoStop = null;
  draft.meta.cycleStartedAt = null;
  draft.meta.cycleOpen = false;
  draft.meta.thinking = false;
  draft.meta.running = false;
  if (draft.settings && draft.settings.enabled) {
    draft.meta.nextCycleAt = new Date(now + pauseMs(draft.settings)).toISOString();
  } else {
    draft.meta.nextCycleAt = null;
  }
}

function cycleIsOpen(meta) {
  if (!meta) return false;
  if (meta.cycleOpen || meta.thinking || meta.running) return true;
  return Boolean(meta.brain && meta.brain.cycleId);
}

function cycleStartedMs(meta) {
  const raw = meta.cycleStartedAt || (meta.brain && meta.brain.at) || '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : NaN;
}

async function noteFailure(store, emit, now, message) {
  let stopped = false;
  await store.update((draft) => {
    draft.meta.thinking = false;
    draft.meta.running = false;
    draft.meta.cycleOpen = false;
    draft.meta.cycleStartedAt = null;
    delete draft.meta.brain;
    draft.meta.cycleErrors = (draft.meta.cycleErrors || 0) + 1;
    if (draft.meta.cycleErrors >= MAX_ERRORS) {
      draft.settings.enabled = false;
      draft.meta.nextCycleAt = null;
      draft.meta.autoStop = STOP_TEXT;
      stopped = true;
    } else {
      draft.meta.nextCycleAt = new Date(now + ERROR_DELAY_MS).toISOString();
    }
  });
  await emit({ type: 'request', message: stopped ? STOP_TEXT : message });
  return stopped ? 'stopped' : 'retry';
}

function webhookSeeds(state) {
  return (state.ownerSeeds || []).filter((row) => row && row.id && !row.consumedAt).slice(0, 20).map((row) => ({
    id: row.id,
    text: row.text || '',
    at: row.at || '',
    from: 'owner',
  }));
}

async function advanceKeeper({ store, hook, post, emit, now = Date.now(), force = false }) {
  const state = store.read();
  const settings = state.settings || {};
  const meta = state.meta || {};
  if (!settings.enabled && !force) {
    if (meta.nextCycleAt) await store.update((draft) => { draft.meta.nextCycleAt = null; });
    return { action: 'off' };
  }
  if (cycleIsOpen(meta)) {
    const started = cycleStartedMs(meta);
    if (Number.isFinite(started) && now - started >= HANG_MS) {
      const action = await noteFailure(store, emit, now, 'Цикл не вернулся за 20 минут. Иду дальше.');
      return { action };
    }
    return { action: 'running' };
  }
  const dueAt = Date.parse(meta.nextCycleAt || '');
  if (meta.nextCycleAt && Number.isFinite(dueAt) && dueAt > now) {
    return { action: 'wait', nextCycleAt: meta.nextCycleAt };
  }
  let claimed = false;
  const requestedAt = new Date(now).toISOString();
  await store.update((draft) => {
    if (cycleIsOpen(draft.meta)) return;
    draft.meta.cycleOpen = true;
    draft.meta.cycleStartedAt = requestedAt;
    claimed = true;
  });
  if (!claimed) return { action: 'running' };
  let woke = false;
  if (hook && hook.configured && post) {
    const queue = (state.ideas || []).filter((idea) => idea.status === 'queue').length;
    woke = await post({
      url: hook.url,
      secret: hook.secret,
      signingSecret: hook.signingSecret,
      mode: hook.mode,
      payload: {
        event: 'gornilo.cycle_requested',
        requestedAt,
        queue,
        source: 'keeper',
        corrections: (state.corrections || []).slice(-50),
        ownerSeeds: webhookSeeds(state),
      },
    });
  }
  if (!woke) {
    const action = await noteFailure(store, emit, now, 'Вебхук мозга не ответил. Повтор через минуту.');
    return { action };
  }
  await store.update((draft) => {
    draft.meta.thinking = true;
    draft.meta.cycleOpen = true;
    draft.meta.cycleStartedAt = requestedAt;
    draft.meta.requestedAt = requestedAt;
    draft.meta.nextCycleAt = null;
    draft.meta.lastWebhookAt = requestedAt;
    bumpCycleCount(draft, now);
  });
  await emit({ type: 'request', message: 'Горнило запустило цикл.' });
  return { action: 'started' };
}

module.exports = {
  HANG_MS,
  ERROR_DELAY_MS,
  STOP_TEXT,
  pauseMs,
  webhookSeeds,
  bumpCycleCount,
  scheduleAfterCycle,
  advanceKeeper,
  cycleIsOpen,
};
