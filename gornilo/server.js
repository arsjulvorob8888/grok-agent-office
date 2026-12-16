// Горнило. Слушает 0.0.0.0:$PORT.
// Без LLM_API_KEY цикл делает внешний мозг через /api/brain/*. Ключ на сервере не обязателен.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { openStore, publicError } = require('./lib/store');
const { sanitizeSettings, newId, clipText, trimIdeas } = require('./lib/defaults');
const { presentState } = require('./lib/view');
const { createLlm, llmStatus, maxCalls } = require('./lib/llm');
const { runCycle } = require('./lib/pipeline');
const { buildPackage, applyResult, moveToSlag, patchPitch, rememberCorrection, rememberClear, pendingOwnerSeeds, MOVE_LABEL, HttpError } = require('./lib/brain');
const { advanceKeeper, bumpCycleCount, cycleIsOpen } = require('./lib/keeper');
const { brainHours, nextRunAt, formatMskHour, acceptanceMessage, alreadyMessage, thinkingMessage } = require('./lib/schedule');
const { webhookConfig, postWebhook, DEBOUNCE_MS } = require('./lib/webhook');

const DEFAULT_PORT = 8787;
const CYCLE_MS_DEFAULT = 45 * 60 * 1000;
const BODY_LIMIT = 256 * 1024;

function buildStamp(iso) {
  const wall = new Date(Date.parse(iso) + 3 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(wall.getUTCDate())}.${pad(wall.getUTCMonth() + 1)}.${wall.getUTCFullYear()}, ${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`;
}

function stampBuild(html, iso) {
  const stamp = buildStamp(iso);
  return Buffer.from(String(html).replaceAll('15.12.2026, 18:46', stamp).replaceAll('15.12.2026, 12:29', stamp));
}

function cycleIntervalMs(env = process.env) {
  const raw = Number(env.GORNILO_CYCLE_MS);
  if (Number.isFinite(raw) && raw >= 60_000) return raw;
  return CYCLE_MS_DEFAULT;
}

function sendJson(res, status, body) {
  const raw = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': raw.length,
    'Cache-Control': 'no-store',
  });
  res.end(raw);
}

function sendBytes(res, status, body, type) {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        const error = new HttpError(413, 'Слишком большое тело запроса.');
        reject(error);
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sameSecret(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function presented(store, llm, everyMs, hours, brainWebhook) {
  const state = store.read();
  const last = state.meta.lastAt ? Date.parse(state.meta.lastAt) : Date.now();
  const requestedAt = state.meta && state.meta.requestedAt;
  const next = requestedAt ? nextRunAt(new Date(), hours) : null;
  const lastBrain = state.meta && state.meta.lastBrainAt ? Date.parse(state.meta.lastBrainAt) : 0;
  return presentState(state, {
    storage: store.mode,
    note: store.note,
    llm,
    everyMs,
    nextAt: new Date(last + everyMs).toISOString(),
    nextRunAt: next ? next.toISOString() : null,
    nextRunLabel: next ? formatMskHour(next) : null,
    brainRecent: lastBrain > 0 && Date.now() - lastBrain < 3 * 60 * 60 * 1000,
    brainWebhook: Boolean(brainWebhook),
  });
}

async function createApp(options = {}) {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const env = options.env || process.env;
  const store = options.store || await openStore({
    databaseUrl: options.databaseUrl,
    dataFile: options.dataFile,
  });
  const llm = options.llm || createLlm(env);
  const everyMs = options.cycleMs || cycleIntervalMs(env);
  const calls = options.maxCalls || maxCalls(env);
  const replayDelay = options.replayDelay !== undefined ? options.replayDelay : 180;
  const token = options.token !== undefined ? options.token : (env.GORNILO_TOKEN || '');
  const hours = options.brainHours || brainHours(env);
  const hook = webhookConfig(env, options);
  const root = path.join(__dirname, 'public');
  const indexHtml = options.indexHtml || fs.readFileSync(path.join(root, 'index.html'));
  const hudPath = path.join(root, 'hud.html');
  const hudHtml = stampBuild(fs.existsSync(hudPath) ? fs.readFileSync(hudPath) : indexHtml, startedAt);
  const theoryHtml = fs.existsSync(path.join(root, 'theory.html'))
    ? fs.readFileSync(path.join(root, 'theory.html'))
    : indexHtml;
  const liveJs = fs.readFileSync(path.join(root, 'live.js'));
  const bindPath = path.join(root, 'hud-bind.js');
  const bindJs = fs.existsSync(bindPath) ? fs.readFileSync(bindPath) : Buffer.from('');
  const clients = new Set();
  let busy = false;
  let authFails = 0;
  let authLockedUntil = 0;
  let timer = null;
  let keeperTimer = null;

  async function emit(event) {
    const full = {
      type: event.type || 'note',
      message: String(event.message || ''),
      at: new Date().toISOString(),
      detail: event.detail || null,
    };
    console.log(full.message);
    await store.update((draft) => {
      draft.events.push(full);
      if (draft.events.length > 200) draft.events.splice(0, draft.events.length - 200);
    });
    const payload = `event: pipeline\ndata: ${JSON.stringify(full)}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch (_) { /* клиент уже ушёл */ }
    }
    return full;
  }

  async function exclusive(work) {
    if (busy) throw new HttpError(409, 'Цикл уже идёт.');
    busy = true;
    try {
      await store.update((draft) => { draft.meta.running = true; });
      return await work();
    } finally {
      busy = false;
      await store.update((draft) => { draft.meta.running = false; }).catch(() => {});
    }
  }

  function authorize(req) {
    if (!token) throw new HttpError(503, 'GORNILO_TOKEN не задан на сервере.');
    if (Date.now() < authLockedUntil) throw new HttpError(429, 'Слишком много неверных ключей. Подождите минуту.');
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const alt = req.headers['x-gornilo-token'];
    const got = bearer || (Array.isArray(alt) ? alt[0] : alt) || '';
    if (!sameSecret(got, token)) {
      authFails += 1;
      if (authFails >= 8) {
        authLockedUntil = Date.now() + 60_000;
        authFails = 0;
      }
      throw new HttpError(401, 'Неверный ключ хозяина.');
    }
    authFails = 0;
  }

  async function requestExternalCycle() {
    const next = nextRunAt(new Date(), hours);
    let requestedAt = '';
    let already = false;
    let shouldPing = false;
    await store.update((draft) => {
      if (draft.meta.requestedAt) {
        already = true;
        requestedAt = draft.meta.requestedAt;
      } else {
        requestedAt = new Date().toISOString();
        draft.meta.requestedAt = requestedAt;
      }
      const last = draft.meta.lastWebhookAt ? Date.parse(draft.meta.lastWebhookAt) : 0;
      const openPack = draft.meta.brain && draft.meta.brain.cycleId && draft.meta.brain.at
        && Date.now() - Date.parse(draft.meta.brain.at) < 20 * 60 * 1000;
      if (hook.configured && !openPack && !draft.meta.cycleOpen && Date.now() - last >= DEBOUNCE_MS) {
        draft.meta.lastWebhookAt = new Date().toISOString();
        draft.meta.cycleOpen = true;
        draft.meta.cycleStartedAt = new Date().toISOString();
        shouldPing = true;
      }
    });
    if (!already) await emit({ type: 'request', message: 'Хозяин запросил цикл' });
    let woke = false;
    if (shouldPing) {
      const queue = store.read().ideas.filter((idea) => idea.status === 'queue').length;
      woke = await postWebhook({
        url: hook.url,
        secret: hook.secret,
        signingSecret: hook.signingSecret,
        mode: hook.mode,
        payload: {
          event: 'gornilo.cycle_requested',
          requestedAt,
          queue,
          corrections: (store.read().corrections || []).slice(-50),
          ownerSeeds: pendingOwnerSeeds(store.read()),
        },
        fetchImpl: options.webhookFetch || options.fetchImpl,
      });
      if (woke) {
        await store.update((draft) => {
          draft.meta.thinking = true;
          draft.meta.cycleOpen = true;
          draft.meta.cycleStartedAt = new Date().toISOString();
          bumpCycleCount(draft, Date.now());
        });
      }
      else {
        await store.update((draft) => {
          draft.meta.cycleOpen = false;
          draft.meta.cycleStartedAt = null;
        });
        console.log('Вебхук мозга не ответил.');
      }
    }
    const base = {
      ok: true,
      missingKey: true,
      already,
      requested: true,
      requestedAt,
      nextRunAt: next.toISOString(),
      thinking: Boolean(store.read().meta.thinking),
      woke,
    };
    if (woke) return { ...base, message: thinkingMessage(requestedAt) };
    if (already) return { ...base, message: alreadyMessage(requestedAt) };
    return { ...base, message: acceptanceMessage(requestedAt, next) };
  }

  async function runInternal() {
    if (!llm.configured) return requestExternalCycle();
    return exclusive(() => runCycle({
      store,
      llm,
      emit,
      fetchImpl: options.fetchImpl,
      maxCalls: calls,
    }));
  }

  async function pingKeeper(now, force) {
    return advanceKeeper({
      store,
      hook,
      emit,
      now,
      force: Boolean(force),
      post: (args) => postWebhook({
        ...args,
        fetchImpl: options.webhookFetch || options.fetchImpl,
      }),
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    try {
      if (req.method === 'GET' && pathname === '/') {
        sendBytes(res, 200, hudHtml, 'text/html; charset=utf-8');
        return;
      }
      if (req.method === 'GET' && pathname === '/simple') {
        sendBytes(res, 200, indexHtml, 'text/html; charset=utf-8');
        return;
      }
      if (req.method === 'GET' && pathname === '/theory') {
        sendBytes(res, 200, theoryHtml, 'text/html; charset=utf-8');
        return;
      }
      if (req.method === 'GET' && pathname === '/live.js') {
        sendBytes(res, 200, liveJs, 'application/javascript; charset=utf-8');
        return;
      }
      if (req.method === 'GET' && pathname === '/hud-bind.js') {
        sendBytes(res, 200, bindJs, 'application/javascript; charset=utf-8');
        return;
      }
      if (req.method === 'GET' && pathname === '/health') {
        const view = presented(store, llm, everyMs, hours, hook.configured);
        sendJson(res, 200, {
          ok: true,
          uptime: Math.floor((Date.now() - startedMs) / 1000),
          startedAt,
          lastTick: view.cycle.lastAt,
          ticks: view.cycle.ticks,
          queue: view.queue.length,
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, presented(store, llm, everyMs, hours, hook.configured));
        return;
      }
      if (req.method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, { ok: true, settings: store.read().settings });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(': stream\n\n');
        clients.add(res);
        const ping = setInterval(() => {
          try { res.write(': ping\n\n'); } catch (_) { clearInterval(ping); }
        }, 20000);
        req.on('close', () => {
          clearInterval(ping);
          clients.delete(res);
        });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/auth/check') {
        const parsed = await readJson(req);
        if (!token) throw new HttpError(503, 'GORNILO_TOKEN не задан на сервере.');
        if (Date.now() < authLockedUntil) throw new HttpError(429, 'Слишком много неверных ключей. Подождите минуту.');
        if (!sameSecret(parsed.token || '', token)) {
          authFails += 1;
          if (authFails >= 8) {
            authLockedUntil = Date.now() + 60_000;
            authFails = 0;
          }
          throw new HttpError(401, 'Неверный ключ хозяина.');
        }
        authFails = 0;
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'PUT' && pathname === '/api/settings') {
        authorize(req);
        const parsed = await readJson(req);
        const previous = store.read().settings || {};
        const settings = sanitizeSettings(parsed.settings || parsed, previous);
        await store.update((draft) => {
          const was = draft.settings && draft.settings.enabled === true;
          draft.settings = settings;
          if (!settings.enabled) {
            draft.meta.nextCycleAt = null;
          } else if (!was && !draft.meta.cycleOpen && !draft.meta.thinking && !draft.meta.running && !(draft.meta.brain && draft.meta.brain.cycleId)) {
            draft.meta.autoStop = null;
            draft.meta.cycleErrors = 0;
            draft.meta.nextCycleAt = new Date().toISOString();
          }
        });
        if (settings.enabled) await pingKeeper();
        sendJson(res, 200, { ok: true, settings: store.read().settings });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/seeds') {
        authorize(req);
        const parsed = await readJson(req);
        const text = clipText(parsed.text, 4000);
        if (!text) throw new HttpError(400, 'Нужен непустой текст зерна.');
        const at = new Date().toISOString();
        const id = newId();
        const waiting = cycleIsOpen(store.read().meta);
        const title = text.length > 140 ? `${text.slice(0, 137)}…` : text;
        await store.update((draft) => {
          draft.notes.push({ id, text, at, fromOwner: true });
          if (draft.notes.length > 100) draft.notes.splice(0, draft.notes.length - 100);
          draft.ownerSeeds = [{ id, text, at, from: 'owner', consumedAt: null }, ...(draft.ownerSeeds || [])].slice(0, 50);
          draft.ideas.push({
            id,
            status: 'queue',
            title,
            essence: text,
            task: '',
            analysis: '',
            pros: '',
            cons: '',
            projects: '',
            firstStep: '',
            links: [],
            scores: null,
            reason: '',
            comment: '',
            decision: '',
            decidedBy: '',
            missing: '',
            improves: [],
            ladderId: '',
            inputs: ['notes'],
            fromOwner: true,
            grainStage: waiting ? 'в очереди на цикл' : 'в синтезе',
            createdAt: at,
            updatedAt: at,
          });
          draft.ideas = trimIdeas(draft.ideas);
          if (waiting) draft.meta.seedRush = true;
          else if (hook.configured) {
            draft.meta.cycleOpen = true;
            draft.meta.cycleStartedAt = at;
          }
        });
        await emit({ type: 'seed', message: `Хозяин вбросил зерно: ${text.slice(0, 180)}` });
        let woke = false;
        if (!waiting && hook.configured) {
          const requestedAt = new Date().toISOString();
          woke = await postWebhook({
            url: hook.url,
            secret: hook.secret,
            signingSecret: hook.signingSecret,
            mode: hook.mode,
            payload: {
              event: 'gornilo.cycle_requested',
              requestedAt,
              queue: store.read().ideas.filter((idea) => idea.status === 'queue').length,
              source: 'seed',
              corrections: (store.read().corrections || []).slice(-50),
              ownerSeeds: pendingOwnerSeeds(store.read()),
            },
            fetchImpl: options.webhookFetch || options.fetchImpl,
          });
          if (woke) {
            await store.update((draft) => {
              draft.meta.thinking = true;
              draft.meta.cycleOpen = true;
              draft.meta.cycleStartedAt = requestedAt;
              draft.meta.requestedAt = requestedAt;
              draft.meta.lastWebhookAt = requestedAt;
              draft.meta.nextCycleAt = null;
              bumpCycleCount(draft, Date.now());
            });
          } else {
            await store.update((draft) => {
              draft.meta.cycleOpen = false;
              draft.meta.cycleStartedAt = null;
            });
          }
        }
        sendJson(res, 201, {
          ok: true,
          id,
          at,
          woke,
          queued: !woke,
          enabled: Boolean(store.read().settings && store.read().settings.enabled),
        });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/notes') {
        authorize(req);
        const parsed = await readJson(req);
        const text = clipText(parsed.text, 4000);
        if (!text) throw new HttpError(400, 'Нужен непустой текст заметки.');
        const note = { id: newId(), text, at: new Date().toISOString() };
        await store.update((draft) => {
          draft.notes.push(note);
          if (draft.notes.length > 100) draft.notes.splice(0, draft.notes.length - 100);
        });
        sendJson(res, 201, { ok: true, note });
        return;
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/notes/')) {
        authorize(req);
        const id = decodeURIComponent(pathname.slice('/api/notes/'.length));
        let removed = false;
        await store.update((draft) => {
          const before = draft.notes.length;
          draft.notes = draft.notes.filter((note) => note.id !== id);
          removed = draft.notes.length !== before;
        });
        if (!removed) throw new HttpError(404, 'Заметка не найдена.');
        sendJson(res, 200, { ok: true });
        return;
      }
      const clearMatch = pathname.match(/^\/api\/folders\/([^/]+)\/clear$/);
      if (req.method === 'POST' && clearMatch) {
        authorize(req);
        const status = decodeURIComponent(clearMatch[1]);
        const names = {
          queue: 'Ждут решения',
          ready: 'ГОТОВЫЕ',
          puzzle: 'ПАЗЛЫ',
          rework: 'НА ДОРАБОТКУ',
          later: 'ОТЛОЖЕНО',
          slag: 'ШЛАК',
        };
        if (!names[status]) throw new HttpError(400, 'Нет такой папки.');
        const parsed = await readJson(req);
        if (parsed.confirm !== true) throw new HttpError(400, 'Нужно подтверждение.');
        const at = new Date().toISOString();
        const wall = new Date(Date.now() + 3 * 3600 * 1000);
        const stamp = `${String(wall.getUTCDate()).padStart(2, '0')}.${String(wall.getUTCMonth() + 1).padStart(2, '0')}.${wall.getUTCFullYear()} ${String(wall.getUTCHours()).padStart(2, '0')}:${String(wall.getUTCMinutes()).padStart(2, '0')} МСК`;
        const note = `очищено хозяином, ${stamp}`;
        const purge = parsed.purge === true;
        if (purge && status !== 'slag') throw new HttpError(400, 'Удалить совсем можно только папку ШЛАК.');
        const ids = [];
        await store.update((draft) => {
          if (purge) {
            draft.ideas.forEach((idea) => {
              if (idea && idea.status === status) ids.push(idea.id);
            });
            draft.ideas = draft.ideas.filter((idea) => !(idea && idea.status === status));
            return;
          }
          draft.ideas.forEach((idea) => {
            if (!idea || idea.status !== status) return;
            rememberClear(draft, idea, at);
            idea.clearUndo = {
              status: idea.status,
              decision: idea.decision || '',
              decidedBy: idea.decidedBy || '',
              comment: idea.comment || '',
              reason: idea.reason || '',
            };
            idea.status = 'archive';
            idea.comment = note;
            idea.decision = 'Архив';
            idea.decidedBy = 'owner';
            idea.updatedAt = at;
            ids.push(idea.id);
          });
        });
        if (!ids.length) throw new HttpError(400, 'Папка пуста.');
        if (purge) {
          await emit({ type: 'decision', message: `Хозяин очистил папку ${names[status]}: ${ids.length} удалено совсем.` });
          sendJson(res, 200, { ok: true, status, count: ids.length, ids, purged: true });
          return;
        }
        await emit({ type: 'decision', message: `Хозяин очистил папку ${names[status]}: ${ids.length} в архив.` });
        sendJson(res, 200, { ok: true, status, count: ids.length, ids });
        return;
      }
      const restoreMatch = pathname.match(/^\/api\/folders\/([^/]+)\/restore$/);
      if (req.method === 'POST' && restoreMatch) {
        authorize(req);
        const status = decodeURIComponent(restoreMatch[1]);
        const parsed = await readJson(req);
        const wanted = new Set(Array.isArray(parsed.ids) ? parsed.ids : []);
        let restored = 0;
        await store.update((draft) => {
          draft.ideas.forEach((idea) => {
            if (!idea || idea.status !== 'archive' || !wanted.has(idea.id)) return;
            const back = idea.clearUndo && idea.clearUndo.status;
            if (back !== status) return;
            idea.status = back;
            idea.decision = idea.clearUndo.decision || '';
            idea.decidedBy = idea.clearUndo.decidedBy || '';
            idea.comment = idea.clearUndo.comment || '';
            idea.reason = idea.clearUndo.reason || '';
            delete idea.clearUndo;
            idea.updatedAt = new Date().toISOString();
            restored += 1;
          });
        });
        if (!restored) throw new HttpError(404, 'Нечего возвращать.');
        await emit({ type: 'decision', message: `Хозяин вернул ${restored} идей в папку.` });
        sendJson(res, 200, { ok: true, restored });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/decisions') {
        authorize(req);
        const parsed = await readJson(req);
        const label = MOVE_LABEL[parsed.decision];
        if (!label) throw new HttpError(400, 'Решение: queue, ready, puzzle, later, rework, slag или archive.');
        const comment = clipText(parsed.comment, 1000);
        const why = clipText(parsed.why, 200);
        if (parsed.decision === 'slag' && !comment) {
          throw new HttpError(400, 'Нужна пометка: зачем шлак.');
        }
        let idea = null;
        await store.update((draft) => {
          idea = draft.ideas.find((item) => item.id === parsed.id);
          if (!idea) return;
          rememberCorrection(draft, idea, parsed.decision, why);
          if (idea.clearUndo) delete idea.clearUndo;
          const at = new Date().toISOString();
          idea.status = parsed.decision;
          idea.decision = label;
          idea.decidedBy = 'owner';
          if (comment) {
            idea.comment = comment;
            idea.comments = Array.isArray(idea.comments) ? idea.comments : [];
            idea.comments.push({ at, text: comment, by: 'owner' });
            if (idea.comments.length > 30) idea.comments.splice(0, idea.comments.length - 30);
          }
          if (parsed.decision === 'rework' && comment) idea.reworkNote = comment;
          if (parsed.decision === 'slag') idea.reason = comment;
          idea.updatedAt = at;
        });
        if (!idea) throw new HttpError(404, 'Идея для решения не найдена.');
        await emit({ type: 'decision', message: `Хозяин: «${idea.title}» → ${label}.${comment ? ` ${comment}` : ''}` });
        sendJson(res, 200, { ok: true, id: idea.id, status: idea.status, decidedBy: 'owner' });
        return;
      }
      const slagMatch = pathname.match(/^\/api\/pitch\/([^/]+)\/slag$/);
      if (req.method === 'POST' && slagMatch) {
        authorize(req);
        const parsed = await readJson(req);
        const result = await moveToSlag({
          store,
          id: decodeURIComponent(slagMatch[1]),
          reason: parsed.reason,
          emit,
        });
        sendJson(res, 200, result);
        return;
      }
      const pitchMatch = pathname.match(/^\/api\/pitch\/([^/]+)$/);
      if (req.method === 'PATCH' && pitchMatch) {
        authorize(req);
        const parsed = await readJson(req);
        const result = await patchPitch({
          store,
          id: decodeURIComponent(pitchMatch[1]),
          body: parsed,
          emit,
        });
        sendJson(res, 200, result);
        return;
      }
      if (req.method === 'POST' && pathname === '/api/cycle') {
        authorize(req);
        const result = await runInternal();
        sendJson(res, 200, result);
        return;
      }
      if (req.method === 'GET' && pathname === '/api/brain/next') {
        authorize(req);
        const pack = await exclusive(() => buildPackage({ store, fetchImpl: options.fetchImpl }));
        sendJson(res, 200, pack);
        return;
      }
      if (req.method === 'POST' && pathname === '/api/brain/result') {
        authorize(req);
        const parsed = await readJson(req);
        const result = await exclusive(() => applyResult({
          store,
          body: parsed,
          emit,
          delayMs: replayDelay,
        }));
        const rush = Boolean(store.read().meta && store.read().meta.seedRush);
        if (rush) {
          await store.update((draft) => {
            draft.meta.seedRush = false;
            draft.meta.nextCycleAt = new Date().toISOString();
          });
        }
        if ((store.read().settings && store.read().settings.enabled) || rush) await pingKeeper(undefined, rush);
        sendJson(res, 200, result);
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Не найдено.' });
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      const error = status === 500 ? 'Внутренняя ошибка.' : err.message;
      if (status === 500) console.error(`Сбой запроса: ${publicError(err)}`);
      if (!res.headersSent) sendJson(res, status, { ok: false, error });
    }
  });

  function startLoop() {
    if (llm.configured && !timer) {
      timer = setInterval(() => {
        if (!(store.read().settings && store.read().settings.enabled)) return;
        runInternal().catch((err) => console.error(`Цикл не пойман: ${publicError(err)}`));
      }, everyMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    if (!keeperTimer) {
      const keeperMs = Number(options.keeperMs) > 0 ? Number(options.keeperMs) : 5000;
      keeperTimer = setInterval(() => {
        pingKeeper().catch((err) => console.error(`Сторож цикла: ${publicError(err)}`));
      }, keeperMs);
      if (typeof keeperTimer.unref === 'function') keeperTimer.unref();
    }
  }

  function stopLoop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (keeperTimer) clearInterval(keeperTimer);
    keeperTimer = null;
  }

  return {
    server,
    store,
    llm,
    emit,
    startLoop,
    tickKeeper: pingKeeper,
    async close() {
      stopLoop();
      for (const client of clients) {
        try { client.end(); } catch (_) { /* уже закрыт */ }
      }
      await new Promise((resolve) => server.close(resolve));
      await store.close();
    },
  };
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    throw new HttpError(400, 'Нужен JSON.');
  }
}

async function main() {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const app = await createApp();
  const status = llmStatus();
  console.log(app.store.note);
  console.log(status.configured
    ? `Внутренняя нейросеть: ${status.model}. Такт ${cycleIntervalMs() / 60000} мин.`
    : 'нет ключа нейросети. Цикл делает внешний мозг.');
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, '0.0.0.0', resolve);
  });
  console.log(`Горнило слушает http://0.0.0.0:${port}`);
  app.startLoop();
  const shutdown = () => {
    console.log('Останавливаюсь.');
    app.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Горнило не запустилось: ${publicError(err)}`);
    process.exit(1);
  });
}

module.exports = { createApp, cycleIntervalMs };
