'use strict';

// Мудрец · Кремль — наставник по чтению, заместитель Путина.
// Отдельного здания и чипа у него нет: он сидит в помещении Кремля,
// а ход пишется под строкой Кремля: «Кремль · Мудрец: …».
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kremlin-sage-'));
process.env.APP_PASSWORD = 'pw-sage';
process.env.AGENT_TOKEN = 'tok-sage';
process.env.AGENT_STATUS_TOKEN = 'status-sage';
process.env.GROK_WEBHOOK_URL = '';
process.env.GROK_WEBHOOK_KEY = '';
process.env.KREMLIN_WEBHOOK_URL = '';
process.env.PUBLIC_URL = 'http://127.0.0.1';
delete process.env.DATABASE_URL;
delete process.env.PORYADOK_INGEST_TOKEN;

const { app, state } = require('../server.js');
const live = require('../lib/live-status');
const puppeteer = require('puppeteer-core');

const DOING = 'Разбираю главу';
const EVENT = `Кремль · Мудрец: ${DOING}`;

function chromePath() {
  return [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/local/bin/google-chrome',
  ].find((item) => item && fs.existsSync(item));
}

function sageOf(list) {
  return (list || []).find((agent) => {
    if (!agent) return false;
    if (agent.id === 'sage') return true;
    const name = String(agent.name || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return name === 'мудрец' || name === 'мудрец · кремль' || name === 'мудрец·кремль';
  });
}

let server;
let browser;
let base;

before(async () => {
  const chrome = chromePath();
  if (!chrome) throw new Error('Chrome не найден. Задайте CHROME_PATH.');
  server = await new Promise((resolve) => {
    const handle = app.listen(0, '127.0.0.1', () => resolve(handle));
  });
  base = `http://127.0.0.1:${server.address().port}`;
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

async function api(pathname, opts = {}) {
  const res = await fetch(base + pathname, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function openPage(viewport) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.setViewport({
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    isMobile: viewport.width < 700,
    hasTouch: viewport.width < 700,
  });
  await page.goto(`${base}/?theme=day`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#roster .chip[data-id="grok"]', { timeout: 8000 });
  page.__errors = errors;
  return page;
}

test('Мудрец не здание на карте: он в помещении Кремля, событие «Кремль · Мудрец: …»', { timeout: 60000 }, async () => {
  const sage = sageOf(state.agents);
  assert.ok(sage, 'в ростере нет Мудреца');
  assert.equal(sage.archived, false);
  assert.equal(sage.parentId, null);
  assert.equal(sage.district, 'Кремль');
  assert.match(sage.role, /чтени/i);
  assert.equal(String(sage.number || '').includes('.'), false);
  assert.ok(state.agents.find((agent) => agent.id === 'grok').links.includes(sage.id));
  assert.equal(live.resolveAgent('Мудрец · Кремль', state.agents).id, sage.id);
  assert.equal(live.resolveAgent('Мудрец', state.agents).id, sage.id);

  const posted = await api('/api/status', {
    method: 'POST',
    headers: { 'x-agent-token': 'tok-sage' },
    body: JSON.stringify({ agent: sage.id, status: 'working', now: DOING }),
  });
  assert.equal(posted.status, 200, JSON.stringify(posted.body));

  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const page = await openPage(viewport);
    try {
      await page.waitForFunction((expected) => {
        const line = document.querySelector('#roster .chip[data-id="grok"] .chip-event');
        return line && line.textContent.replace(/\s+/g, ' ').trim() === expected;
      }, { timeout: 12000 }, EVENT);

      const view = await page.evaluate((id) => {
        const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
        const events = [...document.querySelectorAll('#roster .chip-event')].map((el) => ({
          host: el.closest('.chip') ? el.closest('.chip').dataset.id : '',
          text: text(el),
        }));
        const chips = [...document.querySelectorAll('#roster .chip')].map((el) => el.dataset.id);
        const mapIds = [...document.querySelectorAll('#agents .agent')].map((el) => el.dataset.id);
        const tags = [...document.querySelectorAll('#overlay .tag')].map((el) => el.dataset.id);
        const buildings = [...document.querySelectorAll('#agents .agent .bld')].map((el) => {
          const agent = el.closest('.agent');
          return agent ? agent.dataset.id : '';
        });
        return {
          events,
          chips,
          mapIds,
          tags,
          buildings,
          sageChip: text(document.querySelector(`#roster .chip[data-id="${id}"] .cn`)),
          sageTag: text(document.querySelector(`#overlay .tag[data-id="${id}"]`)),
          financeEvents: text(document.querySelector('#roster .chip[data-id="finance"] .chip-events')),
        };
      }, sage.id);

      assert.deepEqual(view.events, [{ host: 'grok', text: EVENT }], `${viewport.width}: ${JSON.stringify(view.events)}`);
      assert.equal(view.mapIds.includes(sage.id), false, `${viewport.width}: Мудрец нарисован отдельным агентом`);
      assert.equal(view.buildings.includes(sage.id), false, `${viewport.width}: у Мудреца отдельное здание`);
      assert.equal(view.chips.includes(sage.id), false, `${viewport.width}: чип Мудреца в нижней полосе`);
      assert.equal(view.tags.includes(sage.id), false, `${viewport.width}: подпись Мудреца на карте`);
      assert.equal(view.sageChip, '');
      assert.equal(view.sageTag, '');
      assert.equal(view.chips.includes('grok'), true);
      assert.equal(view.chips.includes('advisor'), true);
      assert.equal(view.chips.includes('finance'), true);
      assert.equal(view.mapIds.includes('grok'), true);
      assert.equal(view.financeEvents, '');
      assert.ok(view.chips.every((id) => id !== 'invest' && id !== 'analyst' && id !== 'temshik'));

      await page.evaluate(() => document.querySelector('#overlay .tag[data-id="grok"]').click());
      await page.waitForSelector('#room.open .room-seat[data-id="grok"]', { timeout: 4000 });
      await page.waitForSelector(`#room.open .room-seat[data-id="${sage.id}"]`, { timeout: 4000 });
      const room = await page.evaluate((id) => {
        const seat = document.querySelector(`#room .room-seat[data-id="${id}"]`);
        const name = seat ? seat.querySelector('.room-name').textContent.replace(/\s+/g, ' ').trim() : '';
        const seats = [...document.querySelectorAll('#room .room-seat')].map((el) => el.dataset.id);
        return {
          name,
          seats,
          fig: !!(seat && seat.querySelector('.room-fig')),
          title: document.querySelector('#roomTitle').textContent.replace(/\s+/g, ' ').trim(),
        };
      }, sage.id);
      assert.equal(room.seats[0], 'grok', `${viewport.width}: ${room.seats.join(',')}`);
      assert.ok(room.seats.includes(sage.id), room.seats.join(','));
      assert.match(room.name, /Мудрец/);
      assert.doesNotMatch(room.name, /Кремль/);
      assert.equal(room.fig, true);
      assert.match(room.title, /Путин/);
      assert.deepEqual(page.__errors, []);
    } finally {
      await page.close();
    }
  }
});
