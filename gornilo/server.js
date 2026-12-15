// Горнило: маленький веб-сервис конвейера идей.
// Слушает 0.0.0.0:$PORT. Ключи моделей — только из окружения, их отсутствие не роняет процесс.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { STAGES, presentIdea, clip } = require('./lib/stages');
const { createProviders } = require('./lib/providers');
const { openStore, publicError } = require('./lib/store');
const { tick } = require('./lib/conveyor');

const DEFAULT_PORT = 8787;
const TICK_MS_DEFAULT = 60_000;
const BODY_LIMIT = 32 * 1024;
const TEXT_LIMIT = 8000;

function tickIntervalMs() {
  const raw = Number(process.env.GORNILO_TICK_MS);
  if (Number.isFinite(raw) && raw >= 1000) return raw;
  return TICK_MS_DEFAULT;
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

function sendHtml(res, html) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': html.length,
    'Cache-Control': 'no-cache',
  });
  res.end(html);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        const error = new Error('Слишком большое тело запроса.');
        error.status = 413;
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

function groupByStage(ideas) {
  const stages = {};
  for (const stage of STAGES) stages[stage] = [];
  for (const item of ideas) {
    const view = presentIdea(item);
    if (!stages[item.stage]) stages[item.stage] = [];
    stages[item.stage].push(view);
  }
  return stages;
}

function createApp(options = {}) {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const providers = options.providers || createProviders();
  const indexHtml = options.indexHtml || fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
  const tickMs = options.tickMs || tickIntervalMs();
  let ticks = 0;
  let lastTick = null;
  let timer = null;
  let ticking = false;
  let store;

  const runtime = {
    async tick() {
      if (ticking) return { kind: 'busy' };
      ticking = true;
      ticks += 1;
      lastTick = new Date().toISOString();
      try {
        return await tick(store, providers);
      } catch (err) {
        const message = `Такт сорвался: ${publicError(err)}`;
        console.error(message);
        try {
          await store.addLog(message, { persist: true });
        } catch (_) { /* журнал тоже недоступен — процесс жив */ }
        return { kind: 'error' };
      } finally {
        ticking = false;
      }
    },
    startLoop() {
      if (timer) return;
      timer = setInterval(() => {
        runtime.tick().catch((err) => {
          console.error(`Такт не пойман: ${publicError(err)}`);
        });
      }, tickMs);
      if (typeof timer.unref === 'function') timer.unref();
    },
    stopLoop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };

  async function health() {
    const ideas = store.listIdeas();
    return {
      ok: true,
      uptime: Math.floor((Date.now() - startedMs) / 1000),
      startedAt,
      lastTick,
      ticks,
      queue: ideas.filter((item) => item.stage !== 'ready').length,
    };
  }

  async function state() {
    const ideas = store.listIdeas();
    const stages = groupByStage(ideas);
    return {
      ok: true,
      storage: store.mode,
      note: store.note,
      startedAt,
      lastTick,
      ticks,
      tickMs,
      queue: (stages.intake || [])
        .concat(stages['sub-ideas'] || [], stages.synthesis || [], stages.filter || []),
      stages,
      log: store.listLog(),
      providers: providers.describe(),
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    try {
      if (req.method === 'GET' && pathname === '/') {
        sendHtml(res, indexHtml);
        return;
      }
      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, await health());
        return;
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, await state());
        return;
      }
      if (req.method === 'POST' && pathname === '/api/seed') {
        const raw = await readBody(req);
        let body;
        try {
          body = raw ? JSON.parse(raw) : null;
        } catch (_) {
          sendJson(res, 400, { ok: false, error: 'Нужен JSON с полем text.' });
          return;
        }
        const text = body && typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) {
          sendJson(res, 400, { ok: false, error: 'Нужен непустой текст идеи.' });
          return;
        }
        if (text.length > TEXT_LIMIT) {
          sendJson(res, 400, { ok: false, error: 'Текст длиннее 8000 знаков.' });
          return;
        }
        const item = await store.addIdea(text);
        try {
          await store.addLog(`В очередь положена идея «${clip(text)}». Этап: приём.`, { persist: true });
        } catch (err) {
          console.error(`Журнал не записал приём: ${publicError(err)}`);
        }
        sendJson(res, 201, { ok: true, item: presentIdea(item) });
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Не найдено.' });
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      const error = status === 413 ? 'Слишком большое тело запроса.' : 'Внутренняя ошибка.';
      if (status === 500) console.error(`Сбой запроса: ${publicError(err)}`);
      if (!res.headersSent) sendJson(res, status, { ok: false, error });
    }
  });

  return {
    server,
    runtime,
    providers,
    async start() {
      store = options.store || await openStore({
        databaseUrl: options.databaseUrl,
      });
      console.log(store.note);
      return this;
    },
    async close() {
      runtime.stopLoop();
      await new Promise((resolve) => server.close(resolve));
      if (store) await store.close();
    },
  };
}

async function main() {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const app = await createApp().start();
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, '0.0.0.0', resolve);
  });
  console.log(`Горнило слушает http://0.0.0.0:${port}. Такт каждые ${tickIntervalMs() / 1000} с.`);
  app.runtime.startLoop();
  setTimeout(() => {
    app.runtime.tick().catch((err) => {
      console.error(`Первый такт не пойман: ${publicError(err)}`);
    });
  }, 1000).unref();

  function shutdown(signal) {
    console.log(`Получен ${signal}, останавливаюсь.`);
    app.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Горнило не запустилось: ${publicError(err)}`);
    process.exit(1);
  });
}

module.exports = { createApp, tickIntervalMs };
