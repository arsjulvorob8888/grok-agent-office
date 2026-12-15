const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../server');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function request(port, method, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path: pathname,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) { json = null; }
        resolve({ status: res.statusCode, raw, json, type: res.headers['content-type'] || '' });
      });
    });
    req.on('error', reject);
    if (body) req.end(body);
    else req.end();
  });
}

async function boot() {
  const app = await createApp({ databaseUrl: '', tickMs: 60_000 }).start();
  const port = await listen(app.server);
  return { app, port };
}

test('корень отдаёт страницу Горнила', async () => {
  const { app, port } = await boot();
  try {
    const res = await request(port, 'GET', '/');
    assert.equal(res.status, 200);
    assert.match(res.type, /text\/html/);
    assert.match(res.raw, /Горнило/);
  } finally {
    await app.close();
  }
});

test('health, пустой посев и состояние', async () => {
  const { app, port } = await boot();
  try {
    const health = await request(port, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(typeof health.json.uptime, 'number');
    assert.equal(typeof health.json.startedAt, 'string');
    assert.equal(health.json.lastTick, null);
    assert.equal(health.json.ticks, 0);
    assert.equal(health.json.queue, 0);

    const bad = await request(port, 'POST', '/api/seed', '{}');
    assert.equal(bad.status, 400);

    const seeded = await request(port, 'POST', '/api/seed', JSON.stringify({ text: '  солнечный парус  ' }));
    assert.equal(seeded.status, 201);
    assert.equal(seeded.json.item.stage, 'intake');
    assert.equal(seeded.json.item.stageLabel, 'приём');
    assert.equal(seeded.json.item.text, 'солнечный парус');

    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.status, 200);
    assert.equal(state.json.storage, 'memory');
    assert.match(state.json.note, /памяти/);
    assert.equal(state.json.queue.length, 1);
    assert.equal(state.json.stages.intake.length, 1);
    assert.match(state.json.log.map((row) => row.message).join('\n'), /солнечный парус/);

    const again = await request(port, 'GET', '/health');
    assert.equal(again.json.queue, 1);
  } finally {
    await app.close();
  }
});

test('такт двигает идею и не падает без ключей', async () => {
  const previous = {
    CLOUDRU_API_KEY: process.env.CLOUDRU_API_KEY,
    CLOUDRU_SECRET: process.env.CLOUDRU_SECRET,
    GROK_WEBHOOK_URL: process.env.GROK_WEBHOOK_URL,
    GROK_WEBHOOK_KEY: process.env.GROK_WEBHOOK_KEY,
    CODEX_CLI_URL: process.env.CODEX_CLI_URL,
  };
  delete process.env.CLOUDRU_API_KEY;
  delete process.env.CLOUDRU_SECRET;
  delete process.env.GROK_WEBHOOK_URL;
  delete process.env.GROK_WEBHOOK_KEY;
  delete process.env.CODEX_CLI_URL;
  const app = await createApp({ databaseUrl: '', tickMs: 60_000 }).start();
  try {
    const idle = await app.runtime.tick();
    assert.equal(idle.kind, 'idle');
    const port = await listen(app.server);
    const seeded = await request(port, 'POST', '/api/seed', JSON.stringify({ text: 'парус' }));
    assert.equal(seeded.status, 201);

    const order = ['sub-ideas', 'synthesis', 'filter', 'ready'];
    for (const stage of order) {
      const result = await app.runtime.tick();
      assert.equal(result.kind, 'move');
      assert.equal(result.item.stage, stage);
    }
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.queue.length, 0);
    assert.equal(state.json.stages.ready.length, 1);
    assert.equal(state.json.providers.every((row) => row.configured === false), true);
    const joined = state.json.log.map((row) => row.message).join('\n');
    assert.match(joined, /ключ не задан/);
    assert.match(joined, /приём → подидеи/);
    assert.match(joined, /синтез/);
    assert.match(joined, /отсев/);
    assert.doesNotMatch(joined, /postgres:\/\//);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await app.close();
  }
});

test('ключ не попадает в ответ, факт наличия виден', async () => {
  process.env.CLOUDRU_API_KEY = 'super-secret-gornilo';
  const { app, port } = await boot();
  try {
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.raw.includes('super-secret-gornilo'), false);
    const cloudru = state.json.providers.find((row) => row.id === 'cloudru');
    assert.equal(cloudru.configured, true);
    const grok = state.json.providers.find((row) => row.id === 'grok');
    assert.equal(grok.configured, false);
  } finally {
    delete process.env.CLOUDRU_API_KEY;
    await app.close();
  }
});

test('битая база не роняет открытие хранилища', async () => {
  const { openStore } = require('../lib/store');
  const store = await openStore({ databaseUrl: 'postgres://u:p@127.0.0.1:1/none' });
  try {
    assert.equal(store.mode, 'memory');
    assert.match(store.note, /база не ответила|pg не установлен/);
    assert.equal(store.note.includes('postgres://u:p'), false);
  } finally {
    await store.close();
  }
});
