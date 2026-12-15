const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');
const { createClient } = require('../public/live.js');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gornilo-'));
  return path.join(dir, 'state.json');
}

function fakeFetch() {
  return {
    ok: true,
    status: 200,
    headers: { get() { return ''; } },
    async text() {
      return '<rss><channel><item><title>Статья альфа</title><link>https://example.com/alpha</link><description>Коротко про альфу и карьеру</description></item></channel></rss>';
    },
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function request(port, method, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path: pathname,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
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
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function boot() {
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    cycleMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  return { app, port };
}

function cycleBody(cycleId) {
  const reason = 'Полная причина отказа: идея не даёт хозяину первого шага и повторяет уже виденное.';
  return {
    cycleId,
    grains: [{ inputId: 'science', title: 'Зерно альфы', spark: 'искра из статьи', sourceUrls: ['https://example.com/alpha'] }],
    crossings: [{ title: 'Карьерный ход из статьи', spark: 'связка науки и карьеры', ladderId: 'devops', parents: ['Зерно альфы'], sourceUrls: ['https://example.com/alpha'] }],
    verdicts: [
      { title: 'Карьерный ход из статьи', verdict: 'pass', scores: { novelty: 4, usefulness: 5, feasibility: 4, fit: 4, firstStep: 5 }, reason: 'Проходит: есть польза и ясный шаг.' },
      { title: 'Пустая витрина для отказа', verdict: 'slag', scores: { novelty: 1, usefulness: 1, feasibility: 2, fit: 1, firstStep: 1 }, reason },
    ],
    editor: [{ title: 'Карьерный ход из статьи', before: 'связка науки и карьеры', after: 'Одна строка в резюме про разбор статьи.' }],
    pitches: [{
      title: 'Карьерный ход из статьи',
      essence: 'Одна строка в резюме про разбор свежей статьи.',
      task: 'DevOps-карьера и удалёнка',
      analysis: 'Статья даёт конкретный повод для строки в резюме.',
      pros: 'Можно сделать за вечер',
      cons: 'Нужен один спокойный час',
      projects: 'Поиск удалённой работы',
      firstStep: 'Дописать одну строку в резюме.',
      links: [
        { title: 'Статья альфа', url: 'https://example.com/alpha' },
        { title: 'Чужая', url: 'https://evil.example/secret' },
      ],
      ladderId: 'devops',
      inputs: ['science'],
    }],
  };
}

test('страница, пульс и состояние без ключа', async () => {
  const { app, port } = await boot();
  try {
    const page = await request(port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.raw, /Плавильня/);
    assert.match(page.raw, /hud-bind\.js/);
    assert.doesNotMatch(page.raw, /18:46/);
    assert.match(page.raw, /СБОРКА \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} МСК/);
    assert.match(page.raw, /✕/);
    const simple = await request(port, 'GET', '/simple');
    assert.equal(simple.status, 200);
    assert.match(simple.raw, /Запустить цикл/);
    assert.match(simple.raw, /HUD/);
    const theory = await request(port, 'GET', '/theory');
    assert.equal(theory.status, 200);
    assert.match(theory.raw, /Горнило/);
    const health = await request(port, 'GET', '/health');
    assert.equal(health.json.ok, true);
    assert.equal(typeof health.json.uptime, 'number');
    assert.equal(typeof health.json.startedAt, 'string');
    assert.equal(health.json.lastTick, null);
    assert.equal(health.json.ticks, 0);
    assert.equal(health.json.queue, 0);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.llm.configured, false);
    assert.match(state.json.llm.message, /нет ключа нейросети/);
    assert.equal(state.json.storage, 'file');
    assert.match(state.json.note, /JSON-файл/);
    assert.equal(JSON.stringify(state.json).includes('test-token'), false);
  } finally {
    await app.close();
  }
});

test('запись без ключа закрыта, с ключом открыта', async () => {
  const { app, port } = await boot();
  try {
    const denied = await request(port, 'POST', '/api/notes', { text: 'заметка' });
    assert.equal(denied.status, 401);
    const note = await request(port, 'POST', '/api/notes', { text: 'заметка про резюме' }, 'test-token');
    assert.equal(note.status, 201);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.notes[0].text, 'заметка про резюме');
    const settings = (await request(port, 'GET', '/api/settings')).json.settings;
    settings.diversity = 'incompatible';
    settings.inputs.find((item) => item.id === 'networks').enabled = false;
    const saved = await request(port, 'PUT', '/api/settings', { settings }, 'test-token');
    assert.equal(saved.status, 200);
    assert.equal(saved.json.settings.diversity, 'incompatible');
    assert.equal(saved.json.settings.inputs.find((item) => item.id === 'networks').enabled, false);
  } finally {
    await app.close();
  }
});

test('внешний мозг: пакет, очередь, шлак, повтор и архив', async () => {
  const { app, port } = await boot();
  try {
    const hidden = await request(port, 'GET', '/api/brain/next');
    assert.equal(hidden.status, 401);
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal(pack.status, 200);
    const same = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal(same.status, 200);
    assert.equal(same.json.cycleId, pack.json.cycleId);
    assert.equal(same.json.createdAt, pack.json.createdAt);
    assert.equal(pack.json.mode, 'external');
    assert.equal(pack.json.ladder.level, 1);
    assert.ok(pack.json.ladderItems.some((item) => item.title.includes('Мосбиржа')));
    const science = pack.json.inputs.find((item) => item.id === 'science');
    assert.ok(science.items.some((item) => item.url === 'https://example.com/alpha'));
    assert.ok(Array.isArray(pack.json.knownTitles));
    assert.equal(typeof pack.json.tasteText, 'string');

    const empty = await request(port, 'POST', '/api/brain/result', {}, 'test-token');
    assert.equal(empty.status, 400);

    const result = await request(port, 'POST', '/api/brain/result', cycleBody(pack.json.cycleId), 'test-token');
    assert.equal(result.status, 200);
    assert.equal(result.json.queued, 1);
    assert.equal(result.json.slag, 1);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.queue.length, 1);
    assert.equal(state.json.queue[0].scores.novelty, 4);
    assert.equal(state.json.queue[0].scores.usefulness, 5);
    assert.equal(state.json.queue[0].links.length, 1);
    assert.equal(state.json.queue[0].links[0].url, 'https://example.com/alpha');
    assert.match(state.json.folders.slag[0].reason, /первого шага/);
    assert.equal(state.json.folders.archive, undefined);
    assert.match(state.json.events.map((event) => event.message).join('\n'), /Шлак/);
    assert.match(state.json.events.map((event) => event.message).join('\n'), /Редактор/);

    const again = await request(port, 'POST', '/api/brain/result', cycleBody(pack.json.cycleId), 'test-token');
    assert.equal(again.status, 409);

    const second = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const duplicate = await request(port, 'POST', '/api/brain/result', cycleBody(second.json.cycleId), 'test-token');
    assert.equal(duplicate.json.queued, 0);
    assert.ok(duplicate.json.dropped >= 1);

    const id = state.json.queue[0].id;
    const decision = await request(port, 'POST', '/api/decisions', { id, decision: 'archive', comment: 'не надо' }, 'test-token');
    assert.equal(decision.status, 200);
    const after = await request(port, 'GET', '/api/state');
    assert.equal(after.json.queue.length, 0);
    assert.equal(JSON.stringify(after.json.folders).includes('Карьерный ход из статьи'), false);
    const third = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.ok(third.json.knownTitles.includes('Карьерный ход из статьи'));
    assert.equal(third.json.taste.some((row) => row.decision === 'Отказ'), true);
  } finally {
    await app.close();
  }
});

test('мозг переносит в шлак и правит питч, не трогая решение хозяина', async () => {
  const { app, port } = await boot();
  try {
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    await request(port, 'POST', '/api/brain/result', cycleBody(pack.json.cycleId), 'test-token');
    const state = await request(port, 'GET', '/api/state');
    const pitch = state.json.queue[0];
    const locked = await request(port, 'POST', '/api/decisions', {
      id: pitch.id,
      decision: 'ready',
      comment: 'берём',
    }, 'test-token');
    assert.equal(locked.status, 200);

    const blocked = await request(port, 'POST', `/api/pitch/${pitch.id}/slag`, {
      reason: 'Мозг передумал, но хозяин уже оставил идею.',
    }, 'test-token');
    assert.equal(blocked.status, 409);
    const still = await request(port, 'GET', '/api/state');
    assert.equal(still.json.folders.ready[0].id, pitch.id);
    assert.equal(still.json.folders.ready[0].decision, 'Оставить');

    const second = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const slagBody = cycleBody(second.json.cycleId);
    slagBody.pitches[0].title = 'Ход, который мозг отправит в шлак';
    slagBody.pitches[0].essence = 'Отдельная суть, не похожая на карьерную строку резюме.';
    slagBody.verdicts[0].title = slagBody.pitches[0].title;
    slagBody.crossings[0].title = slagBody.pitches[0].title;
    slagBody.editor[0].title = slagBody.pitches[0].title;
    await request(port, 'POST', '/api/brain/result', slagBody, 'test-token');
    const open = (await request(port, 'GET', '/api/state')).json.queue[0];
    const noKey = await request(port, 'POST', `/api/pitch/${open.id}/slag`, { reason: 'Длинная причина без ключа хозяина.' });
    assert.equal(noKey.status, 401);
    const empty = await request(port, 'POST', `/api/pitch/${open.id}/slag`, { reason: ' ' }, 'test-token');
    assert.equal(empty.status, 400);
    const slag = await request(port, 'POST', `/api/pitch/${open.id}/slag`, {
      reason: 'Полная причина: шаг не помогает хозяину и повторяет уже виденное.',
    }, 'test-token');
    assert.equal(slag.status, 200);
    assert.equal(slag.json.status, 'slag');
    assert.equal(slag.json.decision, '');
    const afterSlag = await request(port, 'GET', '/api/state');
    assert.equal(afterSlag.json.queue.length, 0);
    assert.equal(afterSlag.json.folders.slag.at(-1).id, open.id);
    assert.equal(afterSlag.json.folders.slag.at(-1).decision, '');
    assert.match(afterSlag.json.events.at(-1).message, /Мозг перенёс в шлак/);

    const third = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const body = cycleBody(third.json.cycleId);
    body.pitches[0].title = 'Другой ход из статьи';
    body.pitches[0].essence = 'Другая строка в резюме, не повтор.';
    body.verdicts[0].title = 'Другой ход из статьи';
    body.crossings[0].title = 'Другой ход из статьи';
    body.editor[0].title = 'Другой ход из статьи';
    await request(port, 'POST', '/api/brain/result', body, 'test-token');
    const fresh = (await request(port, 'GET', '/api/state')).json.queue[0];
    const patched = await request(port, 'PATCH', `/api/pitch/${fresh.id}`, {
      title: 'Ход в резюме без шаблона',
      projects: 'Только DevOps',
      scores: { novelty: 3, usefulness: 4, feasibility: 4, fit: 5, firstStep: 4 },
    }, 'test-token');
    assert.equal(patched.status, 200);
    assert.deepEqual(patched.json.changed.sort(), ['projects', 'scores', 'title']);
    assert.equal(patched.json.decision, '');
    const edited = await request(port, 'GET', '/api/state');
    const saved = edited.json.queue[0];
    assert.equal(saved.title, 'Ход в резюме без шаблона');
    assert.equal(saved.projects, 'Только DevOps');
    assert.equal(saved.scores.fit, 5);
    assert.equal(saved.decision, '');
    assert.equal(saved.status, 'queue');
    const journal = edited.json.events.at(-1).message;
    assert.match(journal, /Правка/);
    assert.match(journal, /Другой ход из статьи/);
    assert.match(journal, /Ход в резюме без шаблона/);
    assert.match(journal, /Только DevOps/);
  } finally {
    await app.close();
  }
});

test('заявка на цикл копится один раз и снимается мозгом', async () => {
  const { app, port } = await boot();
  try {
    const first = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(first.status, 200);
    assert.equal(first.json.already, false);
    assert.match(first.json.message, /Заявка на цикл принята в \d{2}:\d{2} МСК\. Цикл считает внешний мозг \(Путин\), ближайший запуск — \d{2}:00 МСК\. Идеи появятся в очереди решений\./);
    const hour = Number(first.json.message.match(/ближайший запуск — (\d{2}):00/)[1]);
    assert.ok([9, 11, 13, 15, 17, 19, 21, 23].includes(hour));
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.cycle.requestedAt, first.json.requestedAt);
    assert.equal(state.json.cycle.nextRunLabel, `${String(hour).padStart(2, '0')}:00`);
    assert.equal(state.json.events.filter((event) => event.message === 'Хозяин запросил цикл').length, 1);

    const second = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(second.json.already, true);
    assert.equal(second.json.requestedAt, first.json.requestedAt);
    assert.match(second.json.message, /^Заявка уже принята в \d{2}:\d{2} МСК\.$/);
    const repeated = await request(port, 'GET', '/api/state');
    assert.equal(repeated.json.events.filter((event) => event.message === 'Хозяин запросил цикл').length, 1);

    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal((await request(port, 'GET', '/api/state')).json.cycle.requestedAt, null);

    const redo = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(redo.json.already, false);
    const result = await request(port, 'POST', '/api/brain/result', {
      cycleId: pack.json.cycleId,
      grains: [],
      crossings: [],
      verdicts: [],
      editor: [],
      pitches: [],
    }, 'test-token');
    assert.equal(result.status, 200);
    assert.equal((await request(port, 'GET', '/api/state')).json.cycle.requestedAt, null);
  } finally {
    await app.close();
  }
});

function bootWithWebhook(webhookFetch) {
  return createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    webhookUrl: 'https://brain.example/hook',
    webhookSecret: 'hook-secret-value',
    webhookFetch,
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
}

test('вебхук будит мозг сразу и не отдаёт секрет', async () => {
  const calls = [];
  const app = await bootWithWebhook(async (url, opts) => {
    calls.push({ url, authorization: opts.headers.Authorization, body: JSON.parse(opts.body) });
    return { status: 200 };
  });
  const port = await listen(app.server);
  try {
    const cycle = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(cycle.status, 200);
    assert.equal(cycle.json.woke, true);
    assert.match(cycle.json.message, /Цикл запущен в \d{2}:\d{2} МСК\. Внешний мозг \(Путин\) уже думает/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://brain.example/hook');
    assert.equal(calls[0].authorization, 'Bearer hook-secret-value');
    assert.equal(calls[0].body.event, 'gornilo.cycle_requested');
    assert.equal(typeof calls[0].body.queue, 'number');
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.brainWebhook, true);
    assert.equal(state.json.cycle.thinking, true);
    assert.equal(state.raw.includes('hook-secret-value'), false);
    assert.equal(state.raw.includes('brain.example'), false);

    const repeat = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(repeat.json.already, true);
    assert.match(repeat.json.message, /Заявка уже принята/);
    assert.equal(calls.length, 1);

    await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const cleared = await request(port, 'GET', '/api/state');
    assert.equal(cleared.json.cycle.thinking, false);
    assert.equal(cleared.json.cycle.requestedAt, null);
    assert.equal(cleared.json.cycle.brainRecent, true);
    assert.equal(cleared.raw.includes('hook-secret-value'), false);
  } finally {
    await app.close();
  }
});

test('вебхук подписывается HMAC и не шлёт Bearer', async () => {
  const secret = '0123456789abcdef'.repeat(4);
  const calls = [];
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    webhookUrl: 'https://brain.example/hook',
    webhookSecret: 'old-bearer-secret',
    webhookSigningSecret: secret,
    webhookFetch: async (url, opts) => {
      calls.push({ url, headers: opts.headers, body: opts.body });
      return { status: 200 };
    },
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  try {
    const cycle = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(cycle.json.woke, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.equal(calls[0].headers['Content-Type'], 'application/json');
    const header = calls[0].headers['X-Gornilo-Signature'];
    const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(header);
    assert.ok(match);
    const expected = crypto.createHmac('sha256', secret).update(`${match[1]}.${calls[0].body}`).digest('hex');
    assert.equal(match[2], expected);
    assert.equal(calls[0].body, JSON.stringify(JSON.parse(calls[0].body)));
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.brainWebhook, true);
    assert.equal(state.raw.includes(secret), false);
    assert.equal(state.raw.includes('old-bearer-secret'), false);
  } finally {
    await app.close();
  }
});

test('упавший вебхук повторяется один раз и оставляет заявку по расписанию', async () => {
  let calls = 0;
  const app = await bootWithWebhook(async () => {
    calls += 1;
    return { status: 503 };
  });
  const port = await listen(app.server);
  try {
    const cycle = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(calls, 2);
    assert.equal(cycle.json.woke, false);
    assert.match(cycle.json.message, /Заявка на цикл принята/);
    assert.match(cycle.json.message, /ближайший запуск/);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.cycle.thinking, false);
    assert.equal(state.json.cycle.requestedAt, cycle.json.requestedAt);
    assert.equal(state.raw.includes('hook-secret-value'), false);
  } finally {
    await app.close();
  }
});

test('внутренний адрес не запрашивается, цикл без ключа не падает', async () => {
  let calls = 0;
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    fetchImpl: async () => { calls += 1; return fakeFetch(); },
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  try {
    const settings = (await request(port, 'GET', '/api/settings')).json.settings;
    for (const input of settings.inputs) {
      input.enabled = input.id === 'science';
      if (input.id === 'science') input.sources = [{ title: 'локальный', url: 'http://127.0.0.1/secret' }];
    }
    const saved = await request(port, 'PUT', '/api/settings', { settings }, 'test-token');
    assert.equal(saved.status, 200);
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal(calls, 0);
    assert.equal(pack.json.inputs[0].items.length, 0);
    assert.match(pack.json.inputs[0].errors.join(' '), /не публичный/);
    const cycle = await request(port, 'POST', '/api/cycle', {}, 'test-token');
    assert.equal(cycle.status, 200);
    assert.equal(cycle.json.missingKey, true);
    assert.match(cycle.json.message, /Заявка на цикл принята/);
  } finally {
    await app.close();
  }
});

test('битая база не роняет сервис', async () => {
  const { openStore } = require('../lib/store');
  const store = await openStore({
    databaseUrl: 'postgres://u:p@127.0.0.1:1/none',
    dataFile: tmpFile(),
  });
  try {
    assert.equal(store.mode, 'file');
    assert.match(store.note, /база не ответила/);
    assert.equal(store.note.includes('postgres://u:p'), false);
  } finally {
    await store.close();
  }
});

test('клиент live.js кладёт ключ в Bearer', async () => {
  const calls = [];
  const client = createClient({
    storage: { getItem() { return ''; }, setItem() {} },
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, async json() { return { ok: true }; } };
    },
  });
  await client.checkToken('secret-token');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer secret-token');
  assert.equal(client.contract, 'gornilo-live-1');
});

test('мозг сам раскладывает папки и не перебивает хозяина', async () => {
  const { app, port } = await boot();
  try {
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const body = cycleBody(pack.json.cycleId);
    body.verdicts.push({
      title: 'Готовый прибор для смены',
      verdict: 'ready',
      reason: 'Законченная идея с ясным шагом и пользой для смены.',
      scores: { novelty: 5, usefulness: 5, feasibility: 4, fit: 5, firstStep: 5 },
    });
    body.pitches.push({
      title: 'Готовый прибор для смены',
      essence: 'Короткий прибор, который закрывает смену целиком.',
      ladderId: 'devops',
      task: 'Смена',
      analysis: 'Разбор готов.',
      pros: 'Ясно',
      cons: 'Нужен час',
      projects: 'Дежурство',
      firstStep: 'Собрать чеклист.',
      links: [{ title: 'Статья альфа', url: 'https://example.com/alpha' }],
      inputs: ['science'],
    });
    body.verdicts.push({
      title: 'Пазл к готовому прибору',
      verdict: 'puzzle',
      improves: [{ text: 'Готовый прибор для смены' }],
      reason: 'Сильная функция: усиливает готовый прибор и сама не запускается.',
    });
    body.verdicts.push({
      title: 'Пазл без цели',
      verdict: 'puzzle',
      reason: 'Нет указания, какой готовый проект эта мысль улучшает.',
    });
    body.verdicts.push({
      title: 'Смена без чертежа',
      verdict: 'rework',
      missing: 'нужен чертёж крепления',
      reason: 'Сильная мысль, но ей нужна корректировка перед делом.',
    });
    body.verdicts.push({
      title: 'Доработка без пояснения',
      verdict: 'rework',
      reason: 'не хватает чертежа узла',
    });
    body.verdicts.push({
      title: 'Доработка совсем пустая',
      verdict: 'rework',
      reason: 'x',
    });
    body.ladderOut = { task: 'Собрать чертёж узла', question: 'Какой узел нарисовать первым?' };
    body.verdicts.push({
      title: 'Хорошая мысль не на сейчас',
      verdict: 'later',
      reason: 'Полезная идея, но сейчас не до неё, выбросить жалко.',
    });
    const posted = await request(port, 'POST', '/api/brain/result', body, 'test-token');
    assert.equal(posted.status, 200);
    assert.equal(posted.json.ready, 1);
    assert.equal(posted.json.puzzle, 1);
    assert.equal(posted.json.later, 1);
    assert.ok(posted.json.warnings.some((line) => line.includes('Пазл без цели') && line.includes('улучшает')));
    assert.ok(posted.json.warnings.some((line) => line.includes('Доработка совсем пустая') && line.includes('не хватает')));
    assert.equal(posted.json.warnings.some((line) => line.includes('Доработка без пояснения')), false);
    const state = await request(port, 'GET', '/api/state');
    const ready = state.json.folders.ready.find((idea) => idea.title === 'Готовый прибор для смены');
    assert.equal(ready.decidedBy, 'brain');
    assert.equal(ready.decision, 'разложил мозг');
    assert.match(ready.essence, /прибор/);
    const puzzle = state.json.folders.puzzle.find((idea) => idea.title === 'Пазл к готовому прибору');
    assert.equal(puzzle.improves[0].text, 'Готовый прибор для смены');
    assert.equal(puzzle.decidedBy, 'brain');
    assert.equal(state.json.folders.puzzle.some((idea) => idea.title === 'Пазл без цели'), false);
    assert.equal(state.json.folders.rework.find((idea) => idea.title === 'Смена без чертежа').missing, 'нужен чертёж крепления');
    assert.equal(state.json.folders.rework.find((idea) => idea.title === 'Доработка без пояснения').missing, 'не хватает чертежа узла');
    assert.equal(state.json.settings.ask.task, 'Собрать чертёж узла');
    assert.equal(state.json.settings.ask.question, 'Какой узел нарисовать первым?');
    assert.equal(state.json.settings.ask.level, 6);
    assert.equal(state.json.folders.later.some((idea) => idea.title === 'Хорошая мысль не на сейчас'), true);
    const owned = state.json.queue[0];
    const locked = await request(port, 'POST', '/api/decisions', {
      id: owned.id,
      decision: 'ready',
      comment: 'берём себе',
    }, 'test-token');
    assert.equal(locked.status, 200);
    assert.equal(locked.json.decidedBy, 'owner');
    const pack2 = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const again = cycleBody(pack2.json.cycleId);
    again.verdicts[0] = {
      id: owned.id,
      title: owned.title,
      verdict: 'slag',
      reason: 'Мозг хочет выкинуть, хотя хозяин уже оставил идею себе.',
    };
    again.pitches[0].title = owned.title;
    const ignored = await request(port, 'POST', '/api/brain/result', again, 'test-token');
    assert.equal(ignored.status, 200);
    const after = await request(port, 'GET', '/api/state');
    const still = after.json.folders.ready.find((idea) => idea.id === owned.id);
    assert.equal(still.decidedBy, 'owner');
    assert.equal(still.decision, 'Оставить');
    assert.equal(still.status, 'ready');
  } finally {
    await app.close();
  }
});

test('хозяин правит идею, переносит её и это уходит мозгу', async () => {
  const { app, port } = await boot();
  try {
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    await request(port, 'POST', '/api/brain/result', cycleBody(pack.json.cycleId), 'test-token');
    const idea = (await request(port, 'GET', '/api/state')).json.queue[0];
    const patched = await request(port, 'PATCH', `/api/pitch/${idea.id}`, {
      title: 'Имя после правки хозяина',
      comment: 'оставь суть, смени только имя',
    }, 'test-token');
    assert.equal(patched.status, 200);
    const moved = await request(port, 'POST', '/api/decisions', {
      id: idea.id,
      decision: 'rework',
      comment: 'добавь чертёж и верни',
    }, 'test-token');
    assert.equal(moved.status, 200);
    const back = await request(port, 'POST', '/api/decisions', {
      id: idea.id,
      decision: 'queue',
      comment: 'вернул в анкету',
    }, 'test-token');
    assert.equal(back.status, 200);
    const slag = await request(port, 'POST', '/api/decisions', {
      id: idea.id,
      decision: 'slag',
      comment: 'пока не надо, слишком сыро',
    }, 'test-token');
    assert.equal(slag.status, 200);
    const restored = await request(port, 'POST', '/api/decisions', {
      id: idea.id,
      decision: 'ready',
      comment: 'всё-таки берём',
    }, 'test-token');
    assert.equal(restored.status, 200);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.folders.ready.find((item) => item.id === idea.id).title, 'Имя после правки хозяина');
    const next = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal(next.json.ownerNotes.some((note) => note.comment === 'всё-таки берём'), true);
    assert.equal(next.json.ownerNotes.some((note) => (note.edits || []).some((edit) => edit.after === 'Имя после правки хозяина')), true);
  } finally {
    await app.close();
  }
});

test('включённое Горнило будит подписанный вебхук один раз', async () => {
  const calls = [];
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    webhookUrl: 'https://brain.example/hook',
    webhookSigningSecret: 'sign-secret',
    webhookFetch: async (url, opts) => {
      calls.push({ url, signature: opts.headers['X-Gornilo-Signature'] });
      return { status: 200 };
    },
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  try {
    const saved = await request(port, 'PUT', '/api/settings', {
      settings: { enabled: true, pauseMinutes: 0 },
    }, 'test-token');
    assert.equal(saved.status, 200);
    assert.equal(saved.json.settings.enabled, true);
    assert.equal(saved.json.settings.pauseMinutes, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://brain.example/hook');
    assert.match(calls[0].signature, /^t=\d+,v1=[0-9a-f]+$/);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.settings.enabled, true);
    assert.equal(state.json.cycle.open, true);
    assert.equal(state.json.cycle.today, 1);
    assert.equal(state.json.nextCycleAt, null);
    const off = await request(port, 'PUT', '/api/settings', { settings: { enabled: false } }, 'test-token');
    assert.equal(off.status, 200);
    const after = await request(port, 'GET', '/api/state');
    assert.equal(after.json.settings.enabled, false);
    assert.equal(after.json.nextCycleAt, null);
    assert.equal(calls.length, 1);
  } finally {
    await app.close();
  }
});

test('три ошибки подряд выключают Горнило, зависший цикл идёт дальше', async () => {
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    webhookUrl: 'https://brain.example/hook',
    webhookSigningSecret: 'sign-secret',
    webhookFetch: async () => ({ status: 500 }),
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  try {
    await app.store.update((draft) => {
      draft.settings.enabled = true;
      draft.meta.cycleOpen = true;
      draft.meta.cycleStartedAt = new Date(Date.now() - 21 * 60 * 1000).toISOString();
    });
    const hung = await app.tickKeeper(Date.now());
    assert.equal(hung.action, 'retry');
    assert.equal(app.store.read().meta.cycleErrors, 1);
    assert.equal(app.store.read().meta.cycleOpen, false);
    const retryAt = Date.parse(app.store.read().meta.nextCycleAt);
    assert.ok(retryAt - Date.now() > 30 * 1000);
    await app.tickKeeper(retryAt + 1000);
    await app.tickKeeper(Date.parse(app.store.read().meta.nextCycleAt) + 1000);
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.settings.enabled, false);
    assert.match(state.json.cycle.autoStop, /три цикла подряд/);
    assert.equal(state.json.nextCycleAt, null);
  } finally {
    await app.close();
  }
});

test('очистка папки уходит в архив и возвращается', async () => {
  const { app, port } = await boot();
  try {
    const first = await request(port, 'POST', '/api/seeds', { text: 'Первое зерно для очистки папки' }, 'test-token');
    const second = await request(port, 'POST', '/api/seeds', { text: 'Второе зерно для очистки папки' }, 'test-token');
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const denied = await request(port, 'POST', '/api/folders/queue/clear', {}, 'test-token');
    assert.equal(denied.status, 400);
    const cleared = await request(port, 'POST', '/api/folders/queue/clear', { confirm: true }, 'test-token');
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.count, 2);
    const archived = await request(port, 'GET', '/api/state');
    assert.equal(archived.json.queue.length, 0);
    assert.equal(archived.json.archive.length, 2);
    assert.match(archived.json.archive[0].comment, /очищено хозяином/);
    assert.equal(archived.json.corrections.filter((row) => row.to === 'archive').length, 2);
    assert.match(archived.json.events.at(-1).message, /очистил папку/);
    const back = await request(port, 'POST', '/api/folders/queue/restore', { ids: cleared.json.ids }, 'test-token');
    assert.equal(back.status, 200);
    assert.equal(back.json.restored, 2);
    const restored = await request(port, 'GET', '/api/state');
    assert.equal(restored.json.queue.length, 2);
    assert.equal(restored.json.archive.length, 0);
  } finally {
    await app.close();
  }
});

test('хозяин переносит на доработку без комментария и в архив', async () => {
  const { app, port } = await boot();
  try {
    const seeded = await request(port, 'POST', '/api/seeds', { text: 'Идея для быстрой кнопки папки' }, 'test-token');
    assert.equal(seeded.status, 201);
    const id = seeded.json.id;
    const bare = await request(port, 'POST', '/api/decisions', { id, decision: 'slag', comment: '' }, 'test-token');
    assert.equal(bare.status, 400);
    const rework = await request(port, 'POST', '/api/decisions', { id, decision: 'rework', comment: '' }, 'test-token');
    assert.equal(rework.status, 200);
    assert.equal(rework.json.status, 'rework');
    const archived = await request(port, 'POST', '/api/decisions', { id, decision: 'archive', comment: '' }, 'test-token');
    assert.equal(archived.status, 200);
    const state = await request(port, 'GET', '/api/state');
    assert.equal((state.json.archive || []).some((item) => item.id === id), true);
    assert.equal((state.json.folders.rework || []).some((item) => item.id === id), false);
  } finally {
    await app.close();
  }
});

test('искра хозяина пишется в базу и будит вебхук с ownerSeeds', async () => {
  const calls = [];
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    webhookUrl: 'https://brain.example/hook',
    webhookSigningSecret: 'sign-secret',
    webhookFetch: async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      return { status: 200 };
    },
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  try {
    const denied = await request(port, 'POST', '/api/seeds', { text: 'тихое зерно' });
    assert.equal(denied.status, 401);
    const posted = await request(port, 'POST', '/api/seeds', { text: 'Своя искра про резюме' }, 'test-token');
    assert.equal(posted.status, 201);
    assert.equal(posted.json.woke, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].source, 'seed');
    assert.equal(calls[0].ownerSeeds[0].text, 'Своя искра про резюме');
    assert.equal(calls[0].ownerSeeds[0].from, 'owner');
    const state = await request(port, 'GET', '/api/state');
    assert.equal(state.json.notes[0].fromOwner, true);
    assert.equal(state.json.queue[0].fromOwner, true);
    assert.equal(state.json.queue[0].grainStage, 'в синтезе');
    assert.match(state.json.events.at(-1).message, /Хозяин вбросил зерно: Своя искра про резюме/);
    const second = await request(port, 'POST', '/api/seeds', { text: 'Второе зерно пока цикл идёт' }, 'test-token');
    assert.equal(second.json.queued, true);
    assert.equal(calls.length, 1);
    const waiting = await request(port, 'GET', '/api/state');
    assert.equal(waiting.json.ownerSeeds[0].text, 'Второе зерно пока цикл идёт');
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal(pack.json.ownerSeeds[0].text, 'Второе зерно пока цикл идёт');
    assert.equal(pack.json.ownerSeeds.some((row) => row.text === 'Своя искра про резюме'), true);
  } finally {
    await app.close();
  }
});

test('перенос идеи мозга пишется в corrections и уходит в вебхук', async () => {
  const calls = [];
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    webhookUrl: 'https://brain.example/hook',
    webhookSigningSecret: 'sign-secret',
    webhookFetch: async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      return { status: 200 };
    },
    fetchImpl: async () => fakeFetch(),
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const port = await listen(app.server);
  try {
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    const body = cycleBody(pack.json.cycleId);
    body.verdicts[0].verdict = 'ready';
    body.verdicts[0].reason = 'Законченная идея, самостоятельный проект для резюме.';
    assert.equal((await request(port, 'POST', '/api/brain/result', body, 'test-token')).status, 200);
    const idea = (await request(port, 'GET', '/api/state')).json.folders.ready.find((item) => item.title === 'Карьерный ход из статьи');
    assert.equal(idea.decidedBy, 'brain');
    const moved = await request(port, 'POST', '/api/decisions', {
      id: idea.id,
      decision: 'later',
      why: 'не сейчас',
    }, 'test-token');
    assert.equal(moved.status, 200);
    const after = await request(port, 'GET', '/api/state');
    assert.equal(after.json.corrections.length, 1);
    assert.deepEqual({
      pitchId: after.json.corrections[0].pitchId,
      title: after.json.corrections[0].title,
      from: after.json.corrections[0].from,
      to: after.json.corrections[0].to,
      comment: after.json.corrections[0].comment,
    }, {
      pitchId: idea.id,
      title: 'Карьерный ход из статьи',
      from: 'ready',
      to: 'later',
      comment: 'не сейчас',
    });
    const next = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.equal(next.json.corrections[0].comment, 'не сейчас');
    const again = await request(port, 'POST', '/api/decisions', {
      id: idea.id,
      decision: 'puzzle',
      why: 'это уже решение хозяина',
    }, 'test-token');
    assert.equal(again.status, 200);
    assert.equal((await request(port, 'GET', '/api/state')).json.corrections.length, 1);
    await request(port, 'POST', '/api/brain/result', {
      cycleId: next.json.cycleId,
      grains: [],
      crossings: [],
      verdicts: [],
      editor: [],
      pitches: [],
    }, 'test-token');
    calls.length = 0;
    assert.equal((await request(port, 'POST', '/api/cycle', {}, 'test-token')).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].event, 'gornilo.cycle_requested');
    assert.equal(calls[0].corrections[0].to, 'later');
    assert.equal(calls[0].corrections[0].comment, 'не сейчас');
  } finally {
    await app.close();
  }
});

test('пункт ЛС с приоритетом уходит мозгу, чужой пункт отбрасывает питч', async () => {
  const { app, port } = await boot();
  try {
    const settings = (await request(port, 'GET', '/api/settings')).json.settings;
    settings.ladder = [
      { id: 'trade', title: 'Трейдинг и Мосбиржа', kind: 'project', priority: 1 },
      { id: 'code', title: 'DevOps и код', kind: 'project', priority: 1 },
      { id: 'army', title: 'Военная служба', kind: 'problem', priority: 2 },
    ];
    const saved = await request(port, 'PUT', '/api/settings', { settings }, 'test-token');
    assert.equal(saved.status, 200);
    assert.equal(saved.json.settings.ladder[0].priority, 1);
    assert.equal(saved.json.settings.ladder[2].kind, 'problem');
    const denied = await request(port, 'PUT', '/api/settings', { settings });
    assert.equal(denied.status, 401);
    const pack = await request(port, 'GET', '/api/brain/next', null, 'test-token');
    assert.deepEqual(pack.json.ladderItems.map((item) => item.id), ['trade', 'code', 'army']);
    assert.equal(pack.json.ladderItems[0].priority, 1);
    assert.ok(pack.json.inputs.length >= 1);
    const body = cycleBody(pack.json.cycleId);
    body.pitches[0].ladderId = 'poker';
    body.pitches.push({
      title: 'Чужой покерный ход',
      essence: 'Идея про винрейт, которой нет в списке хозяина.',
      ladderId: 'poker',
      inputs: ['science'],
    });
    body.pitches.push({
      title: 'Ход по трейдингу',
      essence: 'Правило входа, которое относится к пункту хозяина.',
      ladderId: 'trade',
      inputs: ['science'],
      links: [{ title: 'Статья альфа', url: 'https://example.com/alpha' }],
    });
    const result = await request(port, 'POST', '/api/brain/result', body, 'test-token');
    assert.equal(result.status, 200);
    assert.ok(result.json.warnings.some((line) => line.includes('пункта нет в списке хозяина')));
    const state = await request(port, 'GET', '/api/state');
    const titles = state.json.queue.map((item) => item.title);
    assert.equal(titles.includes('Чужой покерный ход'), false);
    assert.equal(titles.includes('Карьерный ход из статьи'), false);
    assert.ok(titles.includes('Ход по трейдингу'));
  } finally {
    await app.close();
  }
});
