'use strict';

// Пауза рутины — не «Ошибка доставки». 400/404 и слово паузы в теле ставят paused.
// 500 и обрыв сети остаются ошибкой доставки и видны в «Процессы сейчас».
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Feed = require('../public/js/feed');
const retry = require('../lib/outbox-retry');
const PAUSE = 'Агент на паузе — приказ не принят';
const KEY = 'kremlin-key-SHOULD-NOT-LOG';
const LEAK = 'LEAK-SHOULD-NOT-LOG';
const TAIL = 'TAIL-SHOULD-NOT-LOG';

delete process.env.DATABASE_URL;
delete process.env.STORE_SCHEMA;

const hits = [];
const pauseBody = `automation is paused Authorization: Bearer ${LEAK} ${KEY} ${'y'.repeat(250)} ${TAIL}`;

const hook = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let text = '';
    try { text = String(JSON.parse(raw || '{}').text || ''); } catch (_) { text = ''; }
    hits.push({ text });
    if (text.includes('PAUSE400')) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end(pauseBody);
      return;
    }
    if (text.includes('PAUSE404')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    if (text.includes('BODY-PAUSE')) {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end('{"error":"webhook disabled"}');
      return;
    }
    if (text.includes('FORBIDDEN')) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('forbidden');
      return;
    }
    if (text.includes('RATE429')) {
      res.writeHead(429, { 'Content-Type': 'text/plain' });
      res.end('slow down');
      return;
    }
    if (text.includes('FAIL500')) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"ok":false}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});

let base;
let server;
let office;
let hookUrl;

function count(marker) {
  return hits.filter((hit) => hit.text.includes(marker)).length;
}

const json = (urlPath, opts = {}) =>
  fetch(base + urlPath, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
  }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }));

function postTask(agent, text) {
  return json('/api/task', {
    method: 'POST',
    headers: { 'x-app-password': 'pw-paused' },
    body: JSON.stringify({ agent, text }),
  });
}

before(async () => {
  await new Promise((resolve) => hook.listen(0, '127.0.0.1', resolve));
  hookUrl = `http://127.0.0.1:${hook.address().port}/hook`;
  process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kremlin-paused-'));
  process.env.APP_PASSWORD = 'pw-paused';
  process.env.AGENT_TOKEN = 'tok-paused';
  process.env.PUBLIC_URL = 'https://example.test';
  process.env.KREMLIN_WEBHOOK_URL = hookUrl;
  process.env.KREMLIN_WEBHOOK_KEY = KEY;
  process.env.OUTBOX_RETRY_BASE_MS = '60000';
  delete process.env.KREMLIN_WEBHOOK_HEADER;
  delete process.env.PORYADOK_INGEST_TOKEN;
  office = require('../server.js');
  server = await new Promise((resolve) => {
    const listening = office.app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server && server.close();
  hook.close();
});

test('классификация паузы и обрезка тела ответа', () => {
  const paused = typeof retry.recipientPaused === 'function'
    ? (status, body) => retry.recipientPaused(status, body)
    : () => false;
  assert.equal(paused(400, ''), true);
  assert.equal(paused(404, 'missing'), true);
  assert.equal(paused(422, 'webhook disabled'), true);
  assert.equal(paused(500, '{"ok":false}'), false);
  assert.equal(paused(200, 'paused'), false);
  assert.equal(paused(0, ''), false);
  const keep = typeof retry.storedOutboxStatus === 'function' ? retry.storedOutboxStatus('paused') : 'queued';
  assert.equal(keep, 'paused');
  const snippet = typeof retry.responseLogSnippet === 'function'
    ? retry.responseLogSnippet(pauseBody, [KEY, LEAK])
    : '';
  assert.match(snippet, /automation is paused/);
  assert.equal(snippet.includes(KEY), false);
  assert.equal(snippet.includes(LEAK), false);
  assert.equal(snippet.includes(TAIL), false);
  assert.ok(snippet.length > 0 && snippet.length <= 200);
});

test('подпись 400 и 404 — пауза, 500 остаётся ошибкой доставки', () => {
  assert.equal(Feed.deliveryCaption(400, { route: 'env', nextRetryAt: '2026-11-18T07:33:00.000Z' }), PAUSE);
  assert.equal(Feed.deliveryCaption(404), PAUSE);
  assert.equal(Feed.deliveryCaption(500, { outboxStatus: 'paused', route: 'env' }), PAUSE);
  assert.equal(Feed.deliveryCaption(200), 'Отправлена');
  assert.equal(Feed.deliveryCaption(200, { outboxStatus: 'delivered' }), 'Доставлено');
  assert.equal(
    Feed.deliveryCaption(500, { route: 'putin', nextRetryAt: '2026-11-18T07:33:00.000Z' }),
    'Ошибка доставки, повтор в 10:33 МСК',
  );
  const pauseTask = {
    id: 't-pause',
    orderStatus: 'sent',
    forwardStatus: 400,
    text: 'PAUSE400',
    history: [{ status: 'sent' }],
  };
  assert.equal(Feed.taskBadge(pauseTask)[1], PAUSE);
  assert.equal(Feed.historyCaption(pauseTask, pauseTask.history[0]), PAUSE);
  assert.match(Feed.taskBadge(pauseTask)[1], /агент на паузе/i);
});

test('пауза не попадает в «Процессы сейчас», ошибка доставки остаётся', () => {
  const now = Date.parse('2026-11-18T12:00:00.000Z');
  const old = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const tasks = [
    { id: 't-pause', orderStatus: 'sent', forwardStatus: 400, createdAt: old, text: 'PAUSE400', agentId: 'health' },
    { id: 't-404', orderStatus: 'sent', forwardStatus: 404, outboxStatus: 'paused', deliveryLabel: PAUSE, createdAt: old, text: 'PAUSE404', agentId: 'finance' },
    { id: 't-fail', orderStatus: 'sent', forwardStatus: 500, deliveryLabel: 'Ошибка доставки 500', createdAt: old, text: 'FAIL500', agentId: 'social' },
    { id: 't-ok', orderStatus: 'sent', forwardStatus: 200, outboxStatus: 'delivered', createdAt: old, text: 'OK200', agentId: 'advisor' },
  ];
  const panel = Feed.processPanel(tasks, [], now, { agents: [], messages: [] });
  const ids = panel.live.concat(panel.undelivered).map((task) => task.id);
  assert.equal(ids.includes('t-pause'), false);
  assert.equal(ids.includes('t-404'), false);
  assert.equal(ids.includes('t-fail'), true);
  assert.match(Feed.taskBadge(tasks[2])[1], /Ошибка доставки/);
});

test('ответ 400 ставит паузу, 500 и сеть остаются ошибкой доставки', async () => {
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args) => { logs.push(args.map(String).join(' ')); origLog(...args); };
  console.error = (...args) => { logs.push(args.map(String).join(' ')); origErr(...args); };
  try {
    const paused = await postTask('health', 'PAUSE400 приказ');
    assert.equal(paused.status, 201);
    assert.equal(paused.body.deliveryLabel, PAUSE);
    assert.match(paused.body.deliveryLabel, /агент на паузе/i);
    assert.equal(paused.body.outboxStatus, 'paused');
    assert.equal(paused.body.orderStatus, 'sent');
    const state = await json('/api/state');
    const item = state.body.outbox.find((entry) => entry.taskId === paused.body.id);
    assert.equal(item.status, 'paused');
    assert.equal(item.attempts, 1);
    assert.match(item.lastError, /^HTTP 400$/);
    const line = logs.find((entry) => entry.startsWith('webhook attempt ') && entry.includes(`id=${item.id}`));
    assert.ok(line, logs.join('\n'));
    assert.match(line, /http=400 /);
    assert.match(line, /body=.*automation is paused/);
    assert.equal(line.includes(KEY), false);
    assert.equal(line.includes(LEAK), false);
    assert.equal(line.includes(TAIL), false);
    assert.equal(line.includes('x-webhook-key'), false);
    assert.equal(line.includes('PAUSE400'), false);
    assert.equal(logs.join('\n').includes(KEY), false);
    assert.equal(count('PAUSE400'), 1);

    const again = await json('/api/outbox/retry', {
      method: 'POST',
      headers: { 'x-app-password': 'pw-paused' },
      body: '{}',
    });
    assert.equal(again.status, 200);
    assert.equal(count('PAUSE400'), 1);

    const manual = await json(`/api/orders/${paused.body.id}/retry`, {
      method: 'POST',
      headers: { 'x-app-password': 'pw-paused' },
      body: '{}',
    });
    assert.equal(manual.status, 200);
    assert.equal(manual.body.sent, 0);
    assert.equal(count('PAUSE400'), 2);
    const afterManual = await json('/api/state');
    const held = afterManual.body.outbox.find((entry) => entry.id === item.id);
    assert.equal(held.status, 'paused');

    const missing = await postTask('finance', 'PAUSE404 приказ');
    assert.equal(missing.body.deliveryLabel, PAUSE);
    assert.equal(missing.body.outboxStatus, 'paused');

    const disabled = await postTask('army', 'BODY-PAUSE приказ');
    assert.equal(disabled.body.deliveryLabel, PAUSE);
    assert.equal(disabled.body.outboxStatus, 'paused');
    assert.equal(disabled.body.forwardStatus, 422);

    const forbidden = await postTask('social', 'FORBIDDEN приказ');
    assert.match(forbidden.body.deliveryLabel, /Ошибка доставки/);
    assert.equal(/агент на паузе/i.test(forbidden.body.deliveryLabel), false);
    assert.equal(/повтор в/.test(forbidden.body.deliveryLabel), false);
    assert.equal(forbidden.body.outboxStatus, 'queued');

    const limited = await postTask('dev', 'RATE429 приказ');
    assert.match(limited.body.deliveryLabel, /Ошибка доставки/);
    assert.match(limited.body.deliveryLabel, /повтор в/);

    const failed = await postTask('social', 'FAIL500 приказ');
    assert.match(failed.body.deliveryLabel, /Ошибка доставки/);
    assert.equal(/агент на паузе/i.test(failed.body.deliveryLabel), false);
    assert.equal(failed.body.outboxStatus, 'queued');

    const sent = await postTask('advisor', 'OK200 приказ');
    assert.equal(sent.body.forwardStatus, 200);
    assert.equal(sent.body.outboxStatus, 'delivered');
    assert.equal(sent.body.deliveryLabel, 'Доставлено');

    const dead = http.createServer();
    await new Promise((resolve) => dead.listen(0, '127.0.0.1', resolve));
    const deadPort = dead.address().port;
    await new Promise((resolve) => dead.close(resolve));
    process.env.KREMLIN_WEBHOOK_URL = `http://127.0.0.1:${deadPort}/down`;
    const broken = await postTask('army', 'NET приказ');
    process.env.KREMLIN_WEBHOOK_URL = hookUrl;
    assert.match(broken.body.deliveryLabel, /Ошибка доставки/);
    assert.equal(/агент на паузе/i.test(broken.body.deliveryLabel), false);
    assert.equal(broken.body.outboxStatus, 'queued');

    const beforeRetry = {
      pause: count('PAUSE400'),
      missing: count('PAUSE404'),
      disabled: count('BODY-PAUSE'),
      forbidden: count('FORBIDDEN'),
      limited: count('RATE429'),
      failed: count('FAIL500'),
      sent: count('OK200'),
    };
    await json('/api/outbox/retry', {
      method: 'POST',
      headers: { 'x-app-password': 'pw-paused' },
      body: '{}',
    });
    assert.equal(count('PAUSE400'), beforeRetry.pause);
    assert.equal(count('PAUSE404'), beforeRetry.missing);
    assert.equal(count('BODY-PAUSE'), beforeRetry.disabled);
    assert.equal(count('FORBIDDEN'), beforeRetry.forbidden);
    assert.equal(count('RATE429'), beforeRetry.limited + 1);
    assert.equal(count('FAIL500'), beforeRetry.failed + 1);
    assert.equal(count('OK200'), beforeRetry.sent);

    const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const pauseTask = office.state.tasks.find((entry) => entry && entry.id === paused.body.id);
    const failTask = office.state.tasks.find((entry) => entry && entry.id === failed.body.id);
    pauseTask.createdAt = hourAgo;
    failTask.createdAt = hourAgo;
    const view = await json('/api/state');
    const shown = Feed.processPanel(view.body.tasks, view.body.routines || [], Date.now(), {
      agents: view.body.agents,
      messages: view.body.messages,
    });
    const visible = shown.live.concat(shown.undelivered);
    assert.equal(visible.some((entry) => entry.id === paused.body.id), false);
    assert.equal(visible.some((entry) => entry.id === failed.body.id), true);

    const chrome = ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome', '/usr/bin/google-chrome-stable']
      .find((candidate) => fs.existsSync(candidate));
    assert.ok(chrome, 'Chrome не найден');
    const puppeteer = require('puppeteer-core');
    const browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 800 });
      await page.goto(`${base}/?agent=health`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const quest = [...document.querySelectorAll('#jList .quest')].find((node) => node.textContent.includes('PAUSE400'));
        return quest && quest.querySelector('.badge');
      }, { timeout: 8000 });
      await page.evaluate((id) => window.Office.openOrder(id), paused.body.id);
      await page.waitForFunction((id) => {
        const quest = document.querySelector('#panel .quest.order-focus');
        return quest && quest.textContent.includes('PAUSE400') && document.body.dataset.openOrder === id;
      }, { timeout: 8000 }, paused.body.id);
      await page.click('#btnProcesses');
      await page.waitForSelector('#processes.open', { timeout: 4000 });
      const screen = await page.evaluate(() => {
        const quest = [...document.querySelectorAll('#jList .quest')].find((node) => node.textContent.includes('PAUSE400'));
        const room = document.querySelector('#panel .quest.order-focus');
        const failedQuest = [...document.querySelectorAll('#jList .quest')].find((node) => node.textContent.includes('FAIL500'));
        return {
          badge: quest ? quest.querySelector('.badge').textContent : '',
          room: room ? room.querySelector('.badge').textContent : '',
          processes: document.querySelector('#procList') ? document.querySelector('#procList').innerText : '',
          failedBadge: failedQuest ? failedQuest.querySelector('.badge').textContent : '',
        };
      });
      assert.equal(screen.badge, PAUSE);
      assert.equal(screen.room, PAUSE);
      assert.match(screen.room, /агент на паузе/i);
      assert.equal(screen.processes.includes('PAUSE400'), false);
      assert.equal(screen.processes.includes('FAIL500'), true);
      assert.match(screen.failedBadge, /Ошибка доставки/);
      assert.match(screen.processes, /Ошибка доставки/);
    } finally {
      await browser.close();
    }
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
});
