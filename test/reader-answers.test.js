'use strict';

// Ящик ответов личной читалки. Рутина пишет Bearer-токеном записи,
// реле читает и подтверждает забор отдельным токеном. Токены в тесте фиктивные.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');

const root = path.join(__dirname, '..');
const WRITE = 'fixture-reader-write';
const READ = 'fixture-reader-read';
const ANSWER_MAX = 20 * 1024;
const databaseUrl = process.env.DATABASE_URL || '';
const skipDb = databaseUrl ? false : 'DATABASE_URL не задан';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function childEnv(extra) {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_CHANNEL_FD;
  delete env.PORYADOK_INGEST_TOKEN;
  env.APP_PASSWORD = 'pw-reader';
  env.AGENT_TOKEN = 'tok-reader';
  env.AGENT_STATUS_TOKEN = 'status-reader';
  env.PUBLIC_URL = 'https://example.test';
  env.KREMLIN_WEBHOOK_URL = '';
  env.KREMLIN_WEBHOOK_KEY = '';
  env.GROK_WEBHOOK_URL = '';
  env.GROK_WEBHOOK_KEY = '';
  if (!Object.prototype.hasOwnProperty.call(extra, 'READER_ANSWERS_WRITE_TOKEN')) {
    env.READER_ANSWERS_WRITE_TOKEN = WRITE;
  }
  if (!Object.prototype.hasOwnProperty.call(extra, 'READER_ANSWERS_READ_TOKEN')) {
    env.READER_ANSWERS_READ_TOKEN = READ;
  }
  return env;
}

async function startOffice(extraEnv) {
  const port = await freePort();
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-reader-'));
  const logs = { out: '', err: '' };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: childEnv({ ...extraEnv, PORT: String(port), UPLOAD_DIR: uploadDir }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { logs.out += chunk; });
  child.stderr.on('data', (chunk) => { logs.err += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const started = Date.now();
  while (Date.now() - started < 20000) {
    if (child.exitCode != null) throw new Error(`сервер завершился ${child.exitCode}\n${logs.out}\n${logs.err}`);
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.status === 200 && (await res.text()) === 'ok') return { base, child, logs };
    } catch (_) { /* ещё стартует */ }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`healthz не ответил\n${logs.out}\n${logs.err}`);
}

async function stopOffice(office) {
  if (!office || !office.child || office.child.exitCode != null) return;
  office.child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => { office.child.kill('SIGKILL'); resolve(); }, 3000);
    office.child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

function json(base, urlPath, opts = {}) {
  return fetch(base + urlPath, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  }).then(async (res) => ({
    status: res.status,
    body: await res.json().catch(() => null),
    text: '',
    headers: res.headers,
  }));
}

function bearer(token) {
  return { authorization: `Bearer ${token}` };
}

function schemaName() {
  return `t_reader_${crypto.randomBytes(4).toString('hex')}`;
}

function quoteSchema(schema) {
  if (!/^t_reader_[a-f0-9]+$/.test(schema)) throw new Error('bad schema');
  return `"${schema}"`;
}

async function withDb(schema, fn) {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    return await fn(pool, quoteSchema(schema));
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${quoteSchema(schema)} CASCADE`).catch(() => {});
    await pool.end();
  }
}

async function answerCount(pool, q) {
  const found = await pool.query(`SELECT count(*)::int AS n FROM ${q}.reader_answers`);
  return found.rows[0].n;
}

function postAnswer(base, body, token = WRITE) {
  return json(base, '/api/reader/answers', {
    method: 'POST',
    headers: bearer(token),
    body: JSON.stringify(body),
  });
}

test('без токена запись отвечает 401 и ничего не пишет', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      const secret = 'черновик-без-токена';
      const body = JSON.stringify({ request_id: 'no-token', command: 'cmd', answer: secret });
      const missing = await json(office.base, '/api/reader/answers', { method: 'POST', body });
      assert.equal(missing.status, 401);
      assert.equal(JSON.stringify(missing.body).includes(secret), false);

      const wrong = await postAnswer(office.base, { request_id: 'bad-token', command: 'cmd', answer: secret }, 'not-the-token');
      assert.equal(wrong.status, 401);

      const password = await json(office.base, '/api/reader/answers', {
        method: 'POST',
        headers: { 'x-app-password': 'pw-reader' },
        body,
      });
      assert.equal(password.status, 401);

      const agent = await json(office.base, '/api/reader/answers', {
        method: 'POST',
        headers: { 'x-agent-token': 'tok-reader' },
        body,
      });
      assert.equal(agent.status, 401);

      const statusTok = await postAnswer(office.base, { request_id: 'status-tok', command: 'cmd', answer: secret }, 'status-reader');
      assert.equal(statusTok.status, 401);

      assert.equal(await answerCount(pool, q), 0);
    } finally {
      await stopOffice(office);
    }
  });
});

test('пустой токен записи отвечает 503 и ничего не пишет', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({
      DATABASE_URL: databaseUrl,
      STORE_SCHEMA: schema,
      READER_ANSWERS_WRITE_TOKEN: '',
      READER_ANSWERS_READ_TOKEN: READ,
    });
    try {
      const missing = await json(office.base, '/api/reader/answers', {
        method: 'POST',
        body: JSON.stringify({ request_id: 'empty-env', command: 'cmd', answer: 'нельзя' }),
      });
      assert.equal(missing.status, 503);
      const presented = await postAnswer(office.base, {
        request_id: 'empty-env',
        command: 'cmd',
        answer: 'нельзя',
      }, WRITE);
      assert.equal(presented.status, 503);
      assert.equal(await answerCount(pool, q), 0);
    } finally {
      await stopOffice(office);
    }
  });
});

test('токен записи и токен чтения не взаимозаменяемы', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      const denied = await postAnswer(office.base, {
        request_id: 'swap',
        command: 'прочитай',
        answer: 'секрет-обмена',
      }, READ);
      assert.equal(denied.status, 401);
      assert.equal(await answerCount(pool, q), 0);

      const saved = await postAnswer(office.base, {
        request_id: 'swap',
        command: 'прочитай',
        answer: 'секрет-обмена',
      }, WRITE);
      assert.equal(saved.status, 201);

      const readWithWrite = await json(office.base, '/api/reader/answers', { headers: bearer(WRITE) });
      assert.equal(readWithWrite.status, 401);
      assert.equal(JSON.stringify(readWithWrite.body).includes('секрет-обмена'), false);

      const ackWithWrite = await json(office.base, '/api/reader/answers/ack', {
        method: 'POST',
        headers: bearer(WRITE),
        body: JSON.stringify({ ids: ['swap'] }),
      });
      assert.equal(ackWithWrite.status, 401);

      const listed = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.equal(listed.status, 200);
      assert.equal(listed.body.answers.length, 1);
      assert.equal(listed.body.answers[0].answer, 'секрет-обмена');

      const row = await pool.query(`SELECT picked_up_at FROM ${q}.reader_answers WHERE request_id = 'swap'`);
      assert.equal(row.rows[0].picked_up_at, null);
    } finally {
      await stopOffice(office);
    }
  });
});

test('повторный POST с тем же request_id обновляет одну запись', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      const first = await postAnswer(office.base, {
        request_id: 'same-id',
        command: 'первая',
        answer: 'ответ-1',
      });
      assert.equal(first.status, 201);
      assert.equal(first.body.ok, true);
      assert.equal(first.body.request_id, 'same-id');
      assert.equal(first.body.answer, undefined);

      const second = await postAnswer(office.base, {
        request_id: 'same-id',
        command: 'вторая',
        answer: 'ответ-2',
      });
      assert.equal(second.status, 200);
      assert.equal(second.body.request_id, 'same-id');
      assert.equal(await answerCount(pool, q), 1);

      const listed = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.equal(listed.status, 200);
      assert.equal(listed.body.answers.length, 1);
      assert.equal(listed.body.answers[0].command, 'вторая');
      assert.equal(listed.body.answers[0].answer, 'ответ-2');
      assert.equal(listed.headers.get('cache-control'), 'no-store');

      const ack = await json(office.base, '/api/reader/answers/ack', {
        method: 'POST',
        headers: bearer(READ),
        body: JSON.stringify({ ids: ['same-id'] }),
      });
      assert.equal(ack.status, 200);
      const hidden = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.deepEqual(hidden.body.answers, []);

      const third = await postAnswer(office.base, {
        request_id: 'same-id',
        command: 'третья',
        answer: 'ответ-3',
      });
      assert.equal(third.status, 200);
      assert.equal(await answerCount(pool, q), 1);
      const again = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.equal(again.body.answers.length, 1);
      assert.equal(again.body.answers[0].answer, 'ответ-3');
      const picked = await pool.query(`SELECT picked_up_at FROM ${q}.reader_answers WHERE request_id = 'same-id'`);
      assert.equal(picked.rows[0].picked_up_at, null);
    } finally {
      await stopOffice(office);
    }
  });
});

test('GET без since отдаёт незабранные, since оставляет только более новые', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      assert.equal((await postAnswer(office.base, { request_id: 'a', command: '1', answer: 'первый' })).status, 201);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal((await postAnswer(office.base, { request_id: 'b', command: '2', answer: 'второй' })).status, 201);
      const all = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.equal(all.status, 200);
      assert.deepEqual(all.body.answers.map((item) => item.request_id), ['a', 'b']);
      const cursor = all.body.answers[0].updated_at;
      assert.equal(typeof cursor, 'string');
      assert.ok(!Number.isNaN(Date.parse(cursor)));

      const newer = await json(office.base, `/api/reader/answers?since=${encodeURIComponent(cursor)}`, {
        headers: bearer(READ),
      });
      assert.equal(newer.status, 200);
      assert.deepEqual(newer.body.answers.map((item) => item.request_id), ['b']);

      const bad = await json(office.base, '/api/reader/answers?since=не-дата', { headers: bearer(READ) });
      assert.equal(bad.status, 400);
      assert.equal(await answerCount(pool, q), 2);
    } finally {
      await stopOffice(office);
    }
  });
});

test('ack помечает picked_up_at и прячет ответ из GET', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      assert.equal((await postAnswer(office.base, { request_id: 'box', command: 'cmd', answer: 'забери' })).status, 201);
      assert.equal((await postAnswer(office.base, { request_id: 'stay', command: 'cmd', answer: 'оставь' })).status, 201);

      const ack = await json(office.base, '/api/reader/answers/ack', {
        method: 'POST',
        headers: bearer(READ),
        body: JSON.stringify({ ids: ['box', 'нет-такого'] }),
      });
      assert.equal(ack.status, 200);
      assert.equal(ack.body.ok, true);
      assert.equal(ack.body.acked, 1);

      const listed = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.deepEqual(listed.body.answers.map((item) => item.request_id), ['stay']);
      const since = await json(office.base, '/api/reader/answers?since=2000-01-01T00:00:00.000Z', {
        headers: bearer(READ),
      });
      assert.deepEqual(since.body.answers.map((item) => item.request_id), ['stay']);

      const row = await pool.query(
        `SELECT picked_up_at IS NOT NULL AS picked FROM ${q}.reader_answers WHERE request_id = 'box'`,
      );
      assert.equal(row.rows[0].picked, true);

      const again = await json(office.base, '/api/reader/answers/ack', {
        method: 'POST',
        headers: bearer(READ),
        body: JSON.stringify({ ids: ['box'] }),
      });
      assert.equal(again.status, 200);
      assert.equal(again.body.acked, 0);

      const noAuth = await json(office.base, '/api/reader/answers/ack', {
        method: 'POST',
        body: JSON.stringify({ ids: ['stay'] }),
      });
      assert.equal(noAuth.status, 401);
      const still = await pool.query(
        `SELECT picked_up_at FROM ${q}.reader_answers WHERE request_id = 'stay'`,
      );
      assert.equal(still.rows[0].picked_up_at, null);
    } finally {
      await stopOffice(office);
    }
  });
});

test('записи старше 7 дней удаляются, шестидневные остаются', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      const version = await pool.query(`SELECT version FROM ${q}.schema_version WHERE version = 13`);
      assert.equal(version.rowCount, 1);
      await pool.query(
        `INSERT INTO ${q}.reader_answers (request_id, command, answer, created_at, updated_at)
         VALUES ('old', 'cmd', 'старый-секрет-8д', now() - interval '8 days', now() - interval '8 days'),
                ('week', 'cmd', 'свежий-секрет-6д', now() - interval '6 days', now() - interval '6 days')`,
      );
      const listed = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.answers.map((item) => item.request_id), ['week']);
      assert.equal(JSON.stringify(listed.body).includes('старый-секрет-8д'), false);
      assert.equal(listed.body.answers[0].answer, 'свежий-секрет-6д');
      const left = await pool.query(`SELECT request_id FROM ${q}.reader_answers ORDER BY request_id`);
      assert.deepEqual(left.rows.map((row) => row.request_id), ['week']);
    } finally {
      await stopOffice(office);
    }
  });
});

test('лимит ответа 20 КБ и request_id не длиннее 64 символов', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async (pool, q) => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      const id64 = 'r'.repeat(64);
      const fit = await postAnswer(office.base, { request_id: id64, command: 'cmd', answer: 'a'.repeat(ANSWER_MAX) });
      assert.equal(fit.status, 201);
      const over = await postAnswer(office.base, {
        request_id: 'too-big',
        command: 'cmd',
        answer: 'b'.repeat(ANSWER_MAX + 1),
      });
      assert.equal(over.status, 413);
      const longId = await postAnswer(office.base, { request_id: 'r'.repeat(65), command: 'cmd', answer: 'x' });
      assert.equal(longId.status, 400);
      const ids = await pool.query(`SELECT request_id FROM ${q}.reader_answers ORDER BY request_id`);
      assert.deepEqual(ids.rows.map((row) => row.request_id), [id64]);
    } finally {
      await stopOffice(office);
    }
  });
});

test('текст ответа не попадает в логи и на публичные страницы', { skip: skipDb }, async () => {
  const schema = schemaName();
  await withDb(schema, async () => {
    const office = await startOffice({ DATABASE_URL: databaseUrl, STORE_SCHEMA: schema });
    try {
      const answer = 'читалка-секрет-b7e19c4d';
      const command = 'команда-b7e19c4d';
      const saved = await postAnswer(office.base, { request_id: 'quiet', command, answer });
      assert.equal(saved.status, 201);
      const listed = await json(office.base, '/api/reader/answers', { headers: bearer(READ) });
      assert.equal(listed.body.answers[0].answer, answer);

      const logs = `${office.logs.out}\n${office.logs.err}`;
      assert.equal(logs.includes(answer), false);
      assert.equal(logs.includes(command), false);
      assert.equal(logs.includes(WRITE), false);
      assert.equal(logs.includes(READ), false);

      const state = await json(office.base, '/api/state');
      assert.equal(JSON.stringify(state.body).includes(answer), false);
      assert.equal(JSON.stringify(state.body).includes(command), false);
      const needs = await json(office.base, '/api/needs');
      assert.equal(JSON.stringify(needs.body).includes(answer), false);
      const page = await fetch(office.base + '/');
      const html = await page.text();
      assert.equal(html.includes(answer), false);
      assert.equal(html.includes(command), false);
    } finally {
      await stopOffice(office);
    }
  });
});
