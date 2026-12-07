'use strict';

// Темщик, Technology Blog и Тестировщик ПО сняты с карты.
// Данные остаются, archived берётся из посева и при старте переписывает уже сохранённое состояние.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const RETIRED = ['temshik', 'blog', 'qa'];
const root = path.join(__dirname, '..');
const savedDatabaseUrl = process.env.DATABASE_URL || '';

delete process.env.DATABASE_URL;
delete process.env.STORE_SCHEMA;
delete process.env.PORYADOK_INGEST_TOKEN;
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kremlin-archive-'));
process.env.APP_PASSWORD = 'pw-archive';
process.env.AGENT_TOKEN = 'tok-archive';
process.env.PUBLIC_URL = 'https://example.test';
process.env.GROK_WEBHOOK_URL = '';
process.env.GROK_WEBHOOK_KEY = '';
process.env.KREMLIN_WEBHOOK_URL = '';
process.env.KREMLIN_WEBHOOK_KEY = '';
process.env.LINK_PING_STAGGER_MS = '0';
process.env.WEBHOOK_SECRETS_KEY = crypto.randomBytes(32).toString('base64');

const { app, state } = require('../server');
const delivery = require('../lib/delivery');
const feed = require('../public/js/feed');
const Status = require('../public/js/agent-status');

function chromePath() {
  return [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/local/bin/google-chrome',
  ].find((item) => item && fs.existsSync(item));
}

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
  env.APP_PASSWORD = 'pw-archive';
  env.AGENT_TOKEN = 'tok-archive';
  env.GROK_WEBHOOK_URL = '';
  env.GROK_WEBHOOK_KEY = '';
  env.KREMLIN_WEBHOOK_URL = '';
  env.KREMLIN_WEBHOOK_KEY = '';
  env.PUBLIC_URL = 'https://example.test';
  return env;
}

async function startChild(extraEnv) {
  const port = await freePort();
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kremlin-archive-child-'));
  const logs = { out: '', err: '' };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: childEnv({ ...extraEnv, PORT: String(port), UPLOAD_DIR: uploadDir }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { logs.out += chunk; });
  child.stderr.on('data', (chunk) => { logs.err += chunk; });
  const officeBase = `http://127.0.0.1:${port}`;
  const started = Date.now();
  let up = false;
  while (Date.now() - started < 20000) {
    if (child.exitCode != null) throw new Error(`сервер завершился ${child.exitCode}\n${logs.out}\n${logs.err}`);
    try {
      const res = await fetch(`${officeBase}/healthz`);
      if (res.status === 200 && (await res.text()) === 'ok') {
        up = true;
        break;
      }
    } catch (_) { /* ещё стартует */ }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  if (!up) throw new Error(`healthz не ответил\n${logs.out}\n${logs.err}`);
  return { base: officeBase, child, logs };
}

async function stopChild(office) {
  if (!office || !office.child || office.child.exitCode != null) return;
  office.child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      office.child.kill('SIGKILL');
      resolve();
    }, 3000);
    office.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function json(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

let base;
let server;
let browser;

before(async () => {
  server = await new Promise((resolve) => {
    const handle = app.listen(0, '127.0.0.1', () => resolve(handle));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  const chrome = chromePath();
  if (!chrome) return;
  const puppeteer = require('puppeteer-core');
  browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('temshik, blog и qa архивны, не видны на карте и не в links живых', { timeout: 40000 }, async () => {
  const { status, body } = await json(`${base}/api/state`);
  assert.equal(status, 200);
  const roomOf = { advisor: 'grok', sage: 'grok' };
  for (const id of RETIRED) {
    const agent = body.agents.find((item) => item.id === id);
    assert.ok(agent, id);
    assert.equal(agent.archived, true, id);
    assert.equal(agent.number, '', id);
    assert.ok(agent.name, id);
    assert.ok(agent.grokAgentId, id);
    assert.equal(Status.inBottomRoster(agent, roomOf), false, id);
  }
  assert.equal(body.agents.find((item) => item.id === 'temshik').parentId, 'finance');
  const visible = body.agents.filter((item) => item && !item.archived);
  const visibleIds = visible.map((item) => item.id);
  for (const id of RETIRED) assert.equal(visibleIds.includes(id), false, id);
  for (const agent of visible) {
    const links = agent.links || [];
    for (const id of RETIRED) assert.equal(links.includes(id), false, `${agent.id} → ${id}`);
  }
  assert.equal(feed.serviceAgents(body.agents).some((item) => RETIRED.includes(item.id)), false);
  for (const id of RETIRED) {
    const denied = await json(`${base}/api/task`, {
      method: 'POST',
      headers: { 'x-app-password': 'pw-archive' },
      body: JSON.stringify({ agent: id, text: 'Новая задача архивному агенту' }),
    });
    assert.equal(denied.status, 409, id);
  }

  assert.ok(browser, 'Chrome не найден');
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${base}/?agent=grok`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#roster .chip[data-id="finance"]', { timeout: 8000 });
    await page.waitForSelector('#panel.open #taskTarget', { timeout: 8000 });
    const placed = await page.evaluate((ids) => ({
      map: ids.filter((id) => document.querySelector(`#agents .agent[data-id="${id}"]`)),
      tags: ids.filter((id) => document.querySelector(`#overlay .tag[data-id="${id}"]`)),
      chips: ids.filter((id) => document.querySelector(`#roster .chip[data-id="${id}"]`)),
      options: ids.filter((id) => [...document.querySelectorAll('#taskTarget option')].some((el) => el.value === id)),
    }), RETIRED);
    assert.deepEqual(placed.map, []);
    assert.deepEqual(placed.tags, []);
    assert.deepEqual(placed.chips, []);
    assert.deepEqual(placed.options, []);
    await page.evaluate(() => document.querySelector('#overlay .tag[data-id="finance"]').click());
    await page.waitForSelector('#room.open .room-seat[data-id="invest"]', { timeout: 4000 });
    const seats = await page.$$eval('#room.open .room-seat', (els) => els.map((el) => el.dataset.id));
    assert.equal(seats.includes('invest'), true);
    assert.equal(seats.includes('analyst'), true);
    for (const id of RETIRED) assert.equal(seats.includes(id), false, id);
  } finally {
    await page.close();
  }
});

test('проверка связи при старте не шлёт задачи temshik, blog и qa', async () => {
  const hits = [];
  const hook = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let agentId = '';
      try { agentId = JSON.parse(raw || '{}').agentId || ''; } catch (_) { agentId = ''; }
      hits.push(agentId || req.url || '');
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise((resolve) => hook.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${hook.address().port}`;
  try {
    const key = 'fixture-archive-ping-key-QQQQ';
    for (const id of RETIRED.concat('dev')) {
      delivery.saveDelivery(state, { noteWebhookTarget() {} }, id, {
        url: `${origin}/${id}`,
        key,
      }, process.env);
    }
    hits.length = 0;
    delivery.scheduleStartupPings(state, process.env, {
      formatAtMsk: () => '01.01 00:00 МСК',
      headersFor: () => ({}),
      publicUrl: 'https://example.test',
      store: {
        noteLinkCheck() {},
        noteLinkCheckRemoved() {},
        flush: () => Promise.resolve(),
      },
    });
    const started = Date.now();
    while (!hits.includes('dev') && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(hits.includes('dev'), true);
    for (const id of RETIRED) assert.equal(hits.includes(id), false, id);
  } finally {
    await new Promise((resolve) => hook.close(resolve));
  }
});

test('сохранённый archived=false у temshik, blog и qa становится true при старте', { skip: savedDatabaseUrl ? false : 'DATABASE_URL не задан' }, async () => {
  const schema = `z_${crypto.randomBytes(4).toString('hex')}`;
  const env = { DATABASE_URL: savedDatabaseUrl, STORE_SCHEMA: schema };
  const first = await startChild(env);
  await stopChild(first);
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: savedDatabaseUrl, max: 1 });
  try {
    await pool.query(
      `UPDATE ${schema}.agent_state
       SET archived = false,
           payload = COALESCE(payload, '{}'::jsonb) || '{"archived":false}'::jsonb
       WHERE id = ANY($1::text[])`,
      [RETIRED],
    );
    await pool.query(
      `UPDATE ${schema}.agent_state
       SET payload = COALESCE(payload, '{}'::jsonb) || '{"links":["army","qa","temshik","blog"]}'::jsonb
       WHERE id = 'grok'`,
    );
  } finally {
    await pool.end();
  }

  const second = await startChild(env);
  const check = new Pool({ connectionString: savedDatabaseUrl, max: 1 });
  try {
    const { body } = await json(`${second.base}/api/state`);
    const visible = body.agents.filter((item) => item && !item.archived);
    for (const id of RETIRED) {
      const agent = body.agents.find((item) => item.id === id);
      assert.equal(agent.archived, true, id);
      assert.equal(agent.name.length > 0, true, id);
    }
    for (const agent of visible) {
      for (const id of RETIRED) assert.equal((agent.links || []).includes(id), false, `${agent.id} → ${id}`);
    }
    assert.ok(body.agents.find((item) => item.id === 'grok').links.includes('army'));
    assert.ok(body.agents.find((item) => item.id === 'grok').links.includes('advisor'));
    const flags = await check.query(
      `SELECT id, archived FROM ${schema}.agent_state WHERE id = ANY($1::text[]) ORDER BY id`,
      [RETIRED],
    );
    assert.deepEqual(flags.rows.map((row) => [row.id, row.archived]), [
      ['blog', true],
      ['qa', true],
      ['temshik', true],
    ]);
  } finally {
    await stopChild(second);
    await check.end();
    const drop = new Pool({ connectionString: savedDatabaseUrl, max: 1 });
    try { await drop.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await drop.end(); }
  }
});
