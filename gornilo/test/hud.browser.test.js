// Проверка HUD в Chrome. Не входит в npm test: гоняется отдельно, чтобы CI не ждал браузер.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gornilo-hud-'));
  return path.join(dir, 'state.json');
}

function chromePath() {
  return [
    process.env.CHROME_PATH,
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean).find((item) => fs.existsSync(item)) || '';
}

let chromium = null;
try { chromium = require('playwright-core').chromium; } catch (_) { chromium = null; }

function idea(id, status, title, input, reason, projects) {
  const now = new Date().toISOString();
  return {
    id,
    status,
    title,
    essence: `Суть: ${title}`,
    task: 'DevOps-карьера и удалёнка',
    analysis: 'Разбор живой идеи',
    pros: 'Можно сделать вечером',
    cons: 'Нужен час',
    projects: projects === undefined ? 'Карьера' : projects,
    firstStep: 'Открыть резюме',
    links: [],
    reason: reason || '',
    comment: '',
    decision: '',
    ladderId: 'devops',
    inputs: input ? [input] : [],
    scores: status === 'queue' ? { novelty: 4, usefulness: 5, feasibility: 3, fit: 4, firstStep: 5 } : null,
    createdAt: now,
    updatedAt: now,
  };
}

const BANNED = [
  'Бэктест входа на дивидендном гэпе',
  'Правило: не покупать за 2 дня',
  'ПРИМЕР ДАННЫХ',
  'Работающий макет на примерных данных',
  'ДЕМО-ПОТОК',
  'демо-пример',
  'Улучшено до v2',
];

async function folderCounts(page) {
  return page.locator('#gx-ov .gx-fold .fk').allTextContents();
}

test('HUD v17 показывает живую очередь и решение', { skip: !chromePath() || !chromium }, async () => {
  const errors = [];
  const blocked = [];
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push(
      idea('live-pitch', 'queue', 'Живой питч про резюме', 'science', '', 'Только карьера DevOps'),
      idea('live-ready', 'ready', 'Готовая проверка экрана', 'notes'),
      idea('live-puzzle', 'puzzle', 'Пазл проверки экрана', 'market'),
      idea('live-later', 'later', 'Отложенная проверка экрана', 'literature'),
      idea('live-rework', 'rework', 'Переделка проверки экрана', 'networks', 'не хватает первого шага'),
      idea('live-slag', 'slag', 'Шлак проверки экрана', '', 'нет пользы хозяину', ''),
    );
    draft.events.push({
      type: 'cycle',
      message: 'Цикл внешнего мозга начат.',
      at: new Date().toISOString(),
    });
    draft.events.push({
      type: 'queue',
      message: 'В очередь: «Живой питч про резюме».',
      at: new Date().toISOString(),
    });
  });
  const port = await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', () => resolve(app.server.address().port));
  });
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('request', (request) => {
      if (/127\.0\.0\.1:8766|localhost:8766/.test(request.url())) blocked.push(request.url());
    });
    await page.addInitScript(() => localStorage.setItem('gornilo-token', 'test-token'));
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => {
      const node = document.getElementById('c-t');
      return node && node.textContent.includes('Живой питч про резюме');
    }, null, { timeout: 15000 });
    await page.waitForFunction(() => {
      const api = window.GorniloHudApi;
      return api && api.labels && api.labels().some((label) => label.includes('Живой питч про резюме'));
    }, null, { timeout: 12000 });
    const blob = JSON.stringify((await page.evaluate(async () => (await fetch('/api/state')).json())));
    const labels = await page.evaluate(() => window.GorniloHudApi.labels());
    labels.forEach((label) => assert.ok(blob.includes(label), label));
    const visible = await page.locator('body').innerText();
    BANNED.forEach((line) => assert.equal(visible.includes(line), false, line));
    assert.deepEqual(await folderCounts(page), ['1', '1', '1', '1']);
    const foldText = await page.locator('#gx-ov .gx-fold').evaluateAll((nodes) => nodes.map((node) => node.textContent).join('\n'));
    const slagText = await page.locator('#gx-ov .gx-bin.slag').evaluate((node) => node.textContent);
    assert.match(foldText, /Готовая проверка экрана/);
    assert.match(slagText, /Шлак проверки экрана/);
    const pitch = await page.locator('#c-fullb').innerText();
    assert.match(pitch, /Только карьера DevOps/);
    assert.match(pitch, /Открыть резюме/);
    assert.match(pitch, /Суть: Живой питч про резюме/);
    ['Военная служба', 'Покер', 'Readrok', 'Трейдинг', 'автоматический конвейер', 'сигнал или фильтр'].forEach((line) => {
      assert.equal(pitch.includes(line), false, line);
    });
    const emptyPitch = await page.evaluate(() => window.GorniloLivePitch({ liveId: 'live-slag', txt: 'Шлак проверки экрана' }));
    assert.match(emptyPitch, /проект не указан/);
    assert.equal(emptyPitch.includes('Трейдинг'), false);
    await page.locator('#c-pz').click({ force: true });
    const ideaWindow = await page.locator('#gx-pg').innerText();
    assert.match(ideaWindow, /Только карьера DevOps|проект не указан/);
    ['Военная служба', 'Покер', 'Readrok', 'Трейдинг', 'автоматический конвейер'].forEach((line) => {
      assert.equal(ideaWindow.includes(line), false, line);
    });
    await page.evaluate(() => { const node = document.getElementById('gx-pg'); if (node) node.remove(); });
    const card = await page.locator('#card').innerText();
    assert.match(card, /Живой питч про резюме/);
    assert.match(card, /Наука/);
    assert.match(card, /новизна/);
    assert.match(card, /\b4\b/);
    assert.equal(/ · v\d+/.test(card), false);
    ['Дюрация', 'Келли', 'Автотесты', 'сайты, каналы, книги', 'v5'].forEach((line) => {
      assert.equal(card.includes(line), false, line);
    });
    assert.match(card, /анкета · ждёт решения/);
    assert.match(card, /Родословная:\s*нет данных/);
    const near = await page.locator('#c-near').innerText();
    assert.equal(near.includes('Автотесты'), false);
    assert.equal(near.includes('Дюрация'), false);
    if (near.trim()) {
      assert.match(near, /Готовая проверка экрана|Пазл проверки экрана|Отложенная проверка экрана|Переделка проверки экрана/);
    }
    assert.equal(card.includes('0.46'), false);
    assert.equal(card.includes('0.98'), false);
    assert.match(visible, /нет связи с сервером|онлайн/);
    const watchMs = Number(process.env.GORNILO_WATCH_MS || 4000);
    const started = Date.now();
    while (Date.now() - started < watchMs) {
      assert.deepEqual(await folderCounts(page), ['1', '1', '1', '1']);
      await page.waitForTimeout(400);
    }
    await page.locator('#live-run').click();
    await page.waitForFunction(() => {
      const toast = document.getElementById('live-toast-text');
      return toast && /Принято|Занято|Ошибка/.test(toast.textContent);
    }, null, { timeout: 8000 });
    await page.fill('#live-comment', 'берём в готовые');
    await page.locator('#card').scrollIntoViewIfNeeded();
    await page.locator('#c-act button[data-d="1"]').click({ force: true });
    await page.waitForFunction(() => {
      const node = document.getElementById('bg-wait');
      return node && node.textContent === '0';
    }, null, { timeout: 10000 });
    await app.emit({ type: 'cycle', message: 'Цикл начат для проверки анимации' });
    await page.waitForFunction(() => {
      const log = document.getElementById('log');
      return log && log.textContent.includes('Цикл начат для проверки анимации');
    }, null, { timeout: 8000 });
    assert.deepEqual(blocked, []);
    const shot = '/opt/cursor/artifacts/gornilo-hud-local.png';
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    await page.screenshot({ path: shot });
    const serious = errors.filter((line) => !/favicon|net::ERR|AudioContext|Failed to load resource/i.test(line));
    assert.deepEqual(serious, []);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('боевой HUD: подписи из состояния, счётчики не мигают', { skip: !chromePath() || !chromium || !process.env.GORNILO_URL }, async () => {
  const root = process.env.GORNILO_URL.replace(/\/$/, '');
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const blocked = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('request', (request) => {
      if (/127\.0\.0\.1:8766|localhost:8766/.test(request.url())) blocked.push(request.url());
    });
    await page.addInitScript(() => {
      window.__sse = [];
      const Orig = window.EventSource;
      window.EventSource = function eventSource(url, options) {
        const source = new Orig(url, options);
        source.addEventListener('pipeline', (event) => { window.__sse.push(String(event.data || '')); });
        return source;
      };
    });
    await page.goto(`${root}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => document.querySelector('#gx-ov .gx-fold .fk'), null, { timeout: 20000 });
    const state = await page.evaluate(async () => (await fetch('/api/state')).json());
    const expected = [
      String((state.queue || []).length),
      String(((state.folders || {}).ready || []).length),
      String(((state.folders || {}).puzzle || []).length),
      String(((state.folders || {}).later || []).length),
    ];
    await page.waitForFunction((want) => {
      const got = [...document.querySelectorAll('#gx-ov .gx-fold .fk')].map((node) => node.textContent);
      return got.join() === want.join();
    }, expected, { timeout: 15000 });
    const blob = JSON.stringify(state);
    const visible = await page.locator('body').innerText();
    BANNED.forEach((line) => assert.equal(visible.includes(line), false, line));
    (state.queue || []).slice(0, 5).forEach((idea) => assert.ok(visible.includes(idea.title), idea.title));
    const started = Date.now();
    const samples = [];
    while (Date.now() - started < 30000) {
      samples.push(await folderCounts(page));
      await page.waitForTimeout(1000);
    }
    const sse = await page.evaluate(() => window.__sse || []);
    if (!sse.length) samples.forEach((sample) => assert.deepEqual(sample, expected));
    const fresh = await page.evaluate(async () => (await fetch('/api/state')).json());
    const now = [
      String((fresh.queue || []).length),
      String(((fresh.folders || {}).ready || []).length),
      String(((fresh.folders || {}).puzzle || []).length),
      String(((fresh.folders || {}).later || []).length),
    ];
    assert.deepEqual(samples[samples.length - 1], now);
    const labels = await page.evaluate(() => (window.GorniloHudApi && window.GorniloHudApi.labels ? window.GorniloHudApi.labels() : []));
    const liveBlob = JSON.stringify(fresh);
    labels.forEach((label) => assert.ok(liveBlob.includes(label), label));
    assert.deepEqual(blocked, []);
    const shot = '/opt/cursor/artifacts/gornilo-hud-live.png';
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    await page.screenshot({ path: shot, fullPage: false });
  } finally {
    await browser.close();
  }
});
