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
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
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
    await page.locator('#gx-ov .gx-fold').nth(1).click();
    await page.waitForFunction(() => /Готовая проверка экрана/.test((document.querySelector('#dlg') || {}).innerText || ''));
    await page.locator('#gx-ov .gx-bin.slag').click();
    await page.waitForFunction(() => /Шлак проверки экрана/.test((document.querySelector('#dlg') || {}).innerText || ''));
    await page.locator('#gx-ov .gx-fold').first().click();
    await page.locator('#dlg .g-card').first().click();
    const pitch = await page.locator('#gx-pg').innerText();
    assert.match(pitch, /Только карьера DevOps/);
    assert.match(pitch, /Открыть резюме/);
    assert.match(pitch, /Суть: Живой питч про резюме/);
    ['Военная служба', 'Покер', 'Readrok', 'Трейдинг', 'автоматический конвейер', 'сигнал или фильтр'].forEach((line) => {
      assert.equal(pitch.includes(line), false, line);
    });
    const emptyPitch = await page.evaluate(() => window.GorniloLivePitch({ liveId: 'live-slag', txt: 'Шлак проверки экрана' }));
    assert.match(emptyPitch, /проект не указан/);
    assert.equal(emptyPitch.includes('Трейдинг'), false);
    await page.evaluate(() => { const node = document.getElementById('c-pz'); if (node) node.click(); });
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
    assert.equal(await page.locator('#live-run').count(), 0);
    await page.evaluate(() => {
      const note = document.getElementById('live-comment');
      if (note) note.value = 'берём в готовые';
      const button = document.querySelector('#c-act button[data-d="1"]');
      if (button) button.click();
    });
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

test('HUD: правка, перезагрузка, перенос и откат', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push(idea('live-pitch', 'queue', 'Живой питч про резюме', 'science', '', 'Только карьера DevOps'));
    draft.settings.enabled = false;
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
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#g-power');
    assert.match(await page.locator('#g-power').innerText(), /выключено/);
    const reworkBin = page.locator('#gx-ov .gx-bin:not(.slag)');
    await page.waitForFunction(() => /Доработка/.test((document.querySelector('#gx-ov .gx-bin:not(.slag)') || {}).textContent || ''));
    assert.equal(await reworkBin.getAttribute('title'), 'Сильные идеи, которым нужны улучшения или новые идеи');
    assert.equal(/склад/i.test(await page.locator('#gx').innerText()), false);
    await reworkBin.click();
    await page.waitForSelector('#dlg h4');
    assert.match(await page.locator('#dlg h4').innerText(), /НА ДОРАБОТКУ/);
    assert.equal(/склад/i.test(await page.locator('#dlg').innerText()), false);
    await page.click('#dlg-x');
    const fold = page.locator('#gx-ov .gx-fold').first();
    assert.match(await fold.innerText(), /Ждут/);
    assert.equal(await fold.locator('.fn').getAttribute('title'), 'идеи, по которым мозгу нужен твой ответ');
    assert.equal(await page.locator('#gx-ov .gx-fold .fs').count(), 0);
    await page.click('#gx-ov .gx-fold .fn');
    await page.waitForSelector('#g-clear-open');
    await page.click('#g-clear-open');
    await page.waitForSelector('#g-clear');
    assert.match(await page.locator('#g-clear').innerText(), /Убрать все 1 идей из папки ЖДУТ ТВОЕГО РЕШЕНИЯ в архив/);
    await page.click('#g-clear-no');
    assert.equal(await page.locator('#g-clear').count(), 0);
    await page.waitForSelector('#dlg .g-card');
    const cardTitle = await page.locator('#dlg .g-card b').first().innerText();
    await page.click('#dlg .g-card');
    await page.waitForSelector('#gx-pg h3');
    assert.equal(await page.locator('#gx-pg h3').innerText(), cardTitle);
    await page.click('#gx-pg .pg-x');
    await page.click('#dlg-x');
    await page.click('#dlg .g-card');
    await page.waitForSelector('#gx-pg');
    await page.click('#g-edit-toggle');
    await page.waitForSelector('#gx-pg [data-field="title"]');
    await page.click('#gx-pg .pg-x');
    await page.click('#g-wait');
    await page.click('#g-edit-toggle');
    await page.waitForSelector('#gx-pg [data-field="title"]');
    await page.fill('#gx-pg [data-field="title"]', 'Питч после правки на экране');
    await page.click('#gx-pg [data-save]');
    await page.waitForFunction(async () => {
      const state = await (await fetch('/api/state')).json();
      return (state.queue[0] || {}).title === 'Питч после правки на экране';
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.click('#g-wait');
    await page.click('#g-edit-toggle');
    await page.waitForSelector('#gx-pg [data-field="title"]');
    assert.equal(await page.locator('#gx-pg [data-field="title"]').inputValue(), 'Питч после правки на экране');
    const before = await page.evaluate(async () => (await fetch('/api/state')).json());
    await page.click('#gx-pg [data-move="later"]');
    await page.waitForFunction(async () => {
      const state = await (await fetch('/api/state')).json();
      return state.queue.length === 0 && (state.folders.later || []).some((item) => item.title === 'Питч после правки на экране');
    });
    const after = await page.evaluate(async () => (await fetch('/api/state')).json());
    const counts = await page.locator('#gx-ov .gx-fold .fk').allInnerTexts();
    assert.deepEqual(counts, [
      String(after.queue.length),
      String(after.folders.ready.length),
      String(after.folders.puzzle.length),
      String(after.folders.later.length),
    ]);
    assert.equal(after.folders.later.length, before.folders.later.length + 1);
    assert.equal(after.folders.later.some((item) => item.title === 'Питч после правки на экране'), true);
    const end = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.equal(end.settings.enabled, false);
    assert.equal(end.nextCycleAt, null);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('боевой HUD: правка переживает перезагрузку и откатывается', async (t) => {
  const base = process.env.GORNILO_URL;
  const token = process.env.GORNILO_TOKEN;
  if (!base || !token || !chromium || !chromePath()) {
    t.skip('нет боевого адреса, ключа или браузера');
    return;
  }
  const root = base.replace(/\/$/, '');
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const shotDir = '/opt/cursor/artifacts';
  fs.mkdirSync(shotDir, { recursive: true });
  let original = null;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.addInitScript((key) => {
      localStorage.setItem('gornilo-token', key);
      localStorage.setItem('gornilo-help-seen', '1');
    }, token);
    await page.goto(`${root}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#g-power', { timeout: 20000 });
    const help = page.locator('#g-help-box');
    if (await help.count() && await help.isVisible()) await page.click('#g-help-x');
    await page.screenshot({ path: path.join(shotDir, 'gornilo-switch.png') });
    const beforeClear = await page.evaluate(async (origin) => (await fetch(`${origin}/api/state`)).json(), root);
    await page.click('#gx-ov .gx-fold .fn');
    await page.waitForSelector('#g-clear-open', { timeout: 15000 });
    await page.click('#g-clear-open');
    await page.waitForSelector('#g-clear');
    assert.match(await page.locator('#g-clear').innerText(), /в архив/);
    await page.click('#g-clear-no');
    const afterCancel = await page.evaluate(async (origin) => (await fetch(`${origin}/api/state`)).json(), root);
    assert.equal((afterCancel.queue || []).length, (beforeClear.queue || []).length);
    assert.equal(((afterCancel.folders || {}).ready || []).length, ((beforeClear.folders || {}).ready || []).length);
    await page.click('#dlg-x');
    const state = await page.evaluate(async (origin) => (await fetch(`${origin}/api/state`)).json(), root);
    const lists = []
      .concat(state.queue || [])
      .concat((state.folders && state.folders.ready) || [])
      .concat((state.folders && state.folders.puzzle) || [])
      .concat((state.folders && state.folders.later) || [])
      .concat((state.folders && state.folders.rework) || [])
      .concat((state.folders && state.folders.slag) || []);
    original = lists[0];
    assert.ok(original, 'на боевом нет ни одной идеи');
    const targetStatus = original.status === 'queue' ? 'later' : 'queue';
    async function openIdea(id) {
      await page.evaluate((ideaId) => {
        const wait = document.getElementById('g-wait');
        if (wait) {
          wait.dataset.id = ideaId;
          wait.click();
        }
      }, id);
      await page.waitForSelector('#gx-pg [data-field="title"]', { timeout: 15000 });
    }
    await openIdea(original.id);
    const marker = `${original.title} · проверка экрана`;
    await page.fill('#gx-pg [data-field="title"]', marker);
    await page.click('#gx-pg [data-save]');
    await page.waitForFunction(async ({ origin, id, marker: title }) => {
      const fresh = await (await fetch(`${origin}/api/state`)).json();
      const ideas = [].concat(fresh.queue || [], ...Object.values(fresh.folders || {}));
      return ideas.some((item) => item.id === id && item.title === title);
    }, { origin: root, id: original.id, marker });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#g-wait', { timeout: 20000 });
    await openIdea(original.id);
    assert.equal(await page.locator('#gx-pg [data-field="title"]').inputValue(), marker);
    await page.screenshot({ path: path.join(shotDir, 'gornilo-edit.png') });
    const before = await page.evaluate(async (origin) => (await fetch(`${origin}/api/state`)).json(), root);
    await page.click(`#gx-pg [data-move="${targetStatus}"]`);
    await page.waitForFunction(async ({ origin, id, status }) => {
      const fresh = await (await fetch(`${origin}/api/state`)).json();
      const bucket = status === 'queue' ? fresh.queue : (fresh.folders || {})[status];
      return (bucket || []).some((item) => item.id === id);
    }, { origin: root, id: original.id, status: targetStatus });
    const after = await page.evaluate(async (origin) => (await fetch(`${origin}/api/state`)).json(), root);
    const counts = await page.locator('#gx-ov .gx-fold .fk').allInnerTexts();
    assert.deepEqual(counts, [
      String(after.queue.length),
      String((after.folders.ready || []).length),
      String((after.folders.puzzle || []).length),
      String((after.folders.later || []).length),
    ]);
    assert.notDeepEqual(
      [before.queue.length, before.folders.ready.length, before.folders.puzzle.length, before.folders.later.length],
      [after.queue.length, after.folders.ready.length, after.folders.puzzle.length, after.folders.later.length],
    );
    await page.screenshot({ path: path.join(shotDir, 'gornilo-moved.png') });
  } finally {
    if (original) {
      await page.evaluate(async ({ origin, idea: saved, key }) => {
        const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
        await fetch(`${origin}/api/pitch/${encodeURIComponent(saved.id)}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            title: saved.title,
            essence: saved.essence || '',
            task: saved.task || '',
            analysis: saved.analysis || '',
            pros: saved.pros || '',
            cons: saved.cons || '',
            projects: saved.projects || '',
            firstStep: saved.firstStep || '',
            comment: saved.comment || '',
            links: saved.links || [],
          }),
        });
        const note = saved.comment || (saved.status === 'slag' || saved.status === 'rework' ? 'возврат после проверки экрана' : '');
        await fetch(`${origin}/api/decisions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: saved.id, decision: saved.status, comment: note }),
        });
        await fetch(`${origin}/api/settings`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ settings: { enabled: false } }),
        });
      }, { origin: root, idea: original, key: token });
    }
    await page.screenshot({ path: path.join(shotDir, 'gornilo-off.png') }).catch(() => {});
    await browser.close();
  }
});

function boxesOverlap(left, right) {
  const gap = 1;
  return left.x < right.x + right.width - gap
    && left.x + left.width > right.x + gap
    && left.y < right.y + right.height - gap
    && left.y + left.height > right.y + gap;
}

test('метрики читаются и не наезжают на 1280 и 390', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push(idea('live-pitch', 'queue', 'Живой питч про резюме', 'science', '', 'Только карьера DevOps'));
    draft.settings.enabled = false;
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
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    fs.mkdirSync('/opt/cursor/artifacts', { recursive: true });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const node = document.getElementById('k-fc');
        return node && node.textContent && node.textContent !== '—' && node.textContent !== 'нет данных';
      });
      await page.click('#g-day > summary');
      const tiles = await page.locator('#gx .gx-kpi').evaluateAll((nodes) => nodes.filter((node) => node.offsetParent).map((node) => {
        const box = node.getBoundingClientRect();
        const caption = node.querySelector('i');
        const cap = caption ? caption.getBoundingClientRect() : null;
        return {
          text: node.innerText.replace(/\s+/g, ' ').trim(),
          box: { x: box.x, y: box.y, width: box.width, height: box.height },
          caption: cap ? { x: cap.x, y: cap.y, width: cap.width, height: cap.height } : null,
        };
      }));
      assert.ok(tiles.length >= 6, `плиток ${tiles.length} на ${width}`);
      tiles.forEach((tile) => {
        assert.ok(tile.box.width >= 110, `${tile.text} узкая на ${width}`);
        assert.equal(tile.text.includes('—'), false, tile.text);
        if (!tile.caption) return;
        assert.ok(tile.caption.x >= tile.box.x - 1 && tile.caption.x + tile.caption.width <= tile.box.x + tile.box.width + 1, tile.text);
        assert.ok(tile.caption.y >= tile.box.y - 1 && tile.caption.y + tile.caption.height <= tile.box.y + tile.box.height + 1, tile.text);
      });
      for (let i = 0; i < tiles.length; i += 1) {
        for (let j = i + 1; j < tiles.length; j += 1) {
          assert.equal(boxesOverlap(tiles[i].box, tiles[j].box), false, `${tiles[i].text} / ${tiles[j].text} на ${width}`);
        }
      }
      await page.screenshot({ path: `/opt/cursor/artifacts/gornilo-kpis-${width}.png`, fullPage: false });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.click('#b-itog');
    await page.waitForSelector('#itog-line');
    const header = await page.locator('#bg-wait').innerText();
    const line = await page.locator('#itog-line').innerText();
    assert.match(line, new RegExp(`ждут решения: ${header.trim()}`));
    assert.equal((await page.locator('body').innerText()).toLowerCase().includes('демо'), false);
    await page.screenshot({ path: '/opt/cursor/artifacts/gornilo-itog.png', fullPage: false });
  } finally {
    await browser.close();
    await app.close();
  }
});

test('кнопки карточки переносят идею и не открывают питч', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push(idea('quick-a', 'queue', 'Быстрая карточка А', 'science', '', 'Карьера'));
    draft.ideas.push(idea('quick-b', 'queue', 'Быстрая карточка Б', 'science', '', 'Карьера'));
    draft.ideas[0].decidedBy = 'brain';
    draft.settings.enabled = false;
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('#live-run').count(), 0);
    for (const level of [2, 3, 4, 5, 6, 1]) {
      await page.click(`#lad [data-ask="${level}"]`);
      await page.waitForFunction((want) => {
        const on = document.querySelectorAll('#lad li.on');
        return on.length === 1 && on[0].getAttribute('data-ask') === String(want);
      }, level);
      await page.waitForFunction(async (want) => {
        const state = await (await fetch('/api/state')).json();
        return state.settings.ask.level === want;
      }, level);
    }
    await page.click('#gx-ov .gx-fold .fn');
    await page.waitForSelector('#dlg .g-qbtn');
    assert.equal(await page.locator('#dlg .g-card').first().locator('.q-queue').count(), 0);
    await page.locator('#dlg .g-card', { hasText: 'Быстрая карточка А' }).locator('.q-ready').click();
    await page.waitForFunction(() => {
      const toast = document.getElementById('live-toast-text');
      return toast && toast.textContent.includes('Перенесено в ГОТОВЫЕ');
    });
    assert.equal(await page.locator('#gx-pg').count(), 0);
    await page.waitForFunction(async () => {
      const state = await (await fetch('/api/state')).json();
      return state.queue.length === 1 && state.folders.ready.some((item) => item.title === 'Быстрая карточка А');
    });
    const header = await page.locator('#g-wait').innerText();
    assert.match(header, /1/);
    const learned = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.ok(learned.corrections.some((row) => row.to === 'ready' && row.title === 'Быстрая карточка А'));
    await page.click('#live-toast-text [data-undo]');
    await page.waitForFunction(async () => {
      const state = await (await fetch('/api/state')).json();
      return state.queue.length === 2;
    });
    await page.locator('#dlg .g-card', { hasText: 'Быстрая карточка Б' }).locator('.q-rework').click();
    await page.waitForFunction(async () => {
      const state = await (await fetch('/api/state')).json();
      return state.folders.rework.some((item) => item.title === 'Быстрая карточка Б');
    });
    await page.waitForSelector('#dlg .g-qbtn');
    await page.evaluate(() => localStorage.removeItem('gornilo-token'));
    const before = await page.locator('#dlg .g-card').count();
    await page.locator('#dlg .g-qbtn').first().click();
    await page.waitForSelector('#dlg .g-qerr:not([hidden])');
    assert.match(await page.locator('#dlg .g-qerr').first().innerText(), /ключ хозяина/);
    assert.equal(await page.locator('#dlg .g-card').count(), before);
    const height = await page.locator('#dlg .g-qbtn').first().evaluate((node) => parseFloat(getComputedStyle(node).minHeight));
    assert.ok(height >= 32);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('окно правки переносит тестовую идею по папкам и показывает ошибку ключа', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push(idea('move-me', 'queue', 'Пропуск на время проверки', 'science', '', 'Только проверка'));
    draft.settings.enabled = false;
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#g-ask');
    assert.match(await page.locator('#g-ask').innerText(), /Сейчас Горнило ищет ответ на вопрос/);
    assert.equal(await page.locator('#f-own').evaluate((node) => node.tagName), 'TEXTAREA');
    await page.fill('#f-own', 'Запуск, доработка и оптимизация Горнила');
    await page.click('#f-own-b');
    await page.waitForFunction(async () => {
      const fresh = await (await fetch('/api/state')).json();
      return fresh.settings.ask && fresh.settings.ask.theme.includes('оптимизация Горнила') && fresh.settings.ask.level === 4;
    });
    assert.match(await page.locator('#g-ask').innerText(), /мозг формулирует задачу/);
    assert.equal(await page.locator('#lad li.on').count(), 1);
    assert.equal(await page.locator('#lad li.on').getAttribute('data-ask'), '4');
    assert.equal(await page.locator('#lad li.past').count(), 0);
    const inputsBefore = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.ok(inputsBefore.settings.inputs.length >= 1);
    await page.click('#g-wait');
    await page.waitForSelector('#gx-pg .pg-dock');
    assert.equal(await page.locator('#g-work').isHidden(), true);
    assert.equal(await page.locator('#gx-pg .pg-count').innerText(), '1 из 1');
    await page.evaluate(() => localStorage.removeItem('gornilo-token'));
    await page.click('#gx-pg [data-move="slag"]');
    await page.waitForFunction(() => {
      const node = document.getElementById('g-work-msg');
      return node && node.textContent.includes('Введи ключ хозяина');
    });
    assert.equal(await page.locator('#gx-pg .pg-h h3').innerText(), 'Пропуск на время проверки');
    const end = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.equal(end.settings.enabled, false);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('окно идеи листает следующую, отменяет перенос и слушает клавиши', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const long = 'Разбор. '.repeat(80);
  await app.store.update((draft) => {
    const first = idea('read-a', 'queue', 'Первая идея окна', 'science', '', 'Карьера');
    const second = idea('read-b', 'queue', 'Вторая идея окна', 'science', '', 'Карьера');
    first.decidedBy = 'brain';
    first.analysis = long;
    first.pros = 'Можно проверить за вечер';
    first.cons = 'Нужен час';
    second.analysis = long;
    draft.ideas.push(first, second);
    draft.settings.enabled = false;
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    fs.mkdirSync('/opt/cursor/artifacts', { recursive: true });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.click('#g-wait');
    await page.waitForSelector('#gx-pg .pg-dock');
    assert.equal(await page.locator('#g-work').isHidden(), true);
    assert.match(await page.locator('#gx-pg').innerText(), /СУТЬ/);
    assert.match(await page.locator('#gx-pg').innerText(), /ПЕРВЫЙ ШАГ/);
    assert.equal(await page.locator('#gx-pg .pg-count').innerText(), '1 из 2');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#gx-pg .pg-h h3').textContent.includes('Вторая'));
    assert.equal(await page.locator('#gx-pg .pg-count').innerText(), '2 из 2');
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('#gx-pg .pg-h h3').textContent.includes('Первая'));
    await page.keyboard.press('KeyE');
    await page.waitForSelector('#g-work:not([hidden])');
    await page.locator('#gx-pg .pg-h').click();
    await page.keyboard.press('KeyE');
    assert.equal(await page.locator('#g-work').isHidden(), true);
    await page.locator('#gx-pg .pg-dock').evaluate((node) => {
      const top = node.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.max(0, top - (window.innerHeight - node.offsetHeight - 8)));
    });
    const dock = await page.locator('#gx-pg .pg-dock').boundingBox();
    assert.ok(dock && dock.y >= 0 && dock.y < 900);
    await page.screenshot({ path: '/opt/cursor/artifacts/idea-dock-1280.png' });
    await page.fill('#g-dock-note', 'не то');
    await page.locator('#gx-pg .pg-h').click();
    await page.keyboard.press('Digit1');
    await page.waitForFunction(() => {
      const title = document.querySelector('#gx-pg .pg-h h3');
      return title && title.textContent.includes('Вторая');
    });
    assert.equal(await page.locator('#gx-pg .pg-count').innerText(), '1 из 1');
    assert.equal(await page.locator('#gx-pg .pg-scroll').evaluate((node) => node.scrollTop), 0);
    const learned = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.ok(learned.corrections.some((row) => row.comment === 'не то' && row.to === 'ready'));
    await page.click('#live-toast-text [data-undo]');
    await page.waitForFunction(() => {
      const title = document.querySelector('#gx-pg .pg-h h3');
      return title && title.textContent.includes('Первая');
    });
    await page.waitForFunction(async () => {
      const fresh = await (await fetch('/api/state')).json();
      return fresh.queue.length === 2;
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#gx-pg .pg-scroll').evaluate((node) => { node.scrollTop = node.scrollHeight / 2; });
    const phone = await page.locator('#gx-pg .pg-act').first().boundingBox();
    assert.ok(phone && phone.height >= 40);
    const rows = await page.locator('#gx-pg .pg-acts').evaluate((node) => {
      const tops = [...node.querySelectorAll('button')].map((button) => Math.round(button.getBoundingClientRect().top));
      return new Set(tops).size;
    });
    assert.ok(rows >= 2);
    await page.screenshot({ path: '/opt/cursor/artifacts/idea-dock-390.png' });
  } finally {
    await browser.close();
    await app.close();
  }
});

test('выключенное Горнило стоит, шапка плавильни без пустот', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push(idea('live-pitch', 'queue', 'Живой питч про резюме', 'science', '', 'Только карьера DevOps'));
    draft.settings.enabled = false;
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
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    fs.mkdirSync('/opt/cursor/artifacts', { recursive: true });
    for (const width of [1024, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#g-livebar');
      const box = await page.evaluate(() => {
        const bar = document.getElementById('g-livebar').getBoundingClientRect();
        const doc = document.documentElement;
        return {
          barH: Math.round(bar.height),
          overflow: doc.scrollWidth - doc.clientWidth,
          brand: (document.getElementById('g-brand') || {}).textContent || '',
        };
      });
      assert.ok(box.barH >= 48 && box.barH <= 120, `шапка ${box.barH} на ${width}`);
      assert.ok(box.overflow <= 2, `горизонтальный скролл ${box.overflow} на ${width}`);
      assert.match(box.brand, /Горнило/);
      await page.screenshot({ path: `/opt/cursor/artifacts/gornilo-top-${width}.png`, fullPage: false });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.GorniloScenePaused === true);
    await page.waitForSelector('#g-idle');
    assert.match(await page.locator('#g-idle').innerText(), /Горнило выключено · режим ожидания/);
    assert.equal(await page.locator('#live-replay').isVisible().catch(() => false), false);
    const sample = () => page.evaluate(() => {
      const canvas = document.getElementById('cv');
      const data = canvas.getContext('2d').getImageData(0, 0, Math.min(canvas.width, 80), Math.min(canvas.height, 80)).data;
      let hash = 0;
      for (let i = 0; i < data.length; i += 17) hash = (hash + data[i] * (i + 1)) % 10000019;
      return hash;
    });
    await page.waitForTimeout(400);
    const first = await sample();
    await page.waitForTimeout(2000);
    assert.equal(await sample(), first);
    assert.equal(await page.evaluate(() => window.GorniloScenePaused), true);
    const end = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.equal(end.settings.enabled, false);
    await page.screenshot({ path: '/opt/cursor/artifacts/gornilo-idle.png', fullPage: false });
  } finally {
    await browser.close();
    await app.close();
  }
});

test('пункты ЛС из браузера уходят на сервер, без ключа не сохраняются', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const local = {
      v: 1,
      dirs: [
        { id: 'trade', n: 'Трейдинг и Мосбиржа', t: 'проект', pr: 1 },
        { id: 'biz', n: 'Свой бизнес', t: 'тема', pr: 3 },
        { id: 'devops', n: 'DevOps и код', t: 'проект', pr: 1 },
        { id: 'army', n: 'Военная служба', t: 'проблема', pr: 2 },
        { id: 'mind', n: 'Мозг и обучение', t: 'тема', pr: 2 },
        { id: 'newp', n: 'Новый проект: идеи для запуска', t: 'тема', pr: 3 },
      ],
    };
    await page.addInitScript((saved) => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
      localStorage.setItem('gornilo-r10-nastroyki', JSON.stringify(saved));
    }, local);
    page.on('pageerror', (err) => console.log('PAGE', err.message));
    page.on('crash', () => console.log('CRASH'));
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(async () => {
      const fresh = await (await fetch('/api/state')).json();
      const titles = (fresh.settings.ladder || []).map((item) => item.title);
      return titles.includes('DevOps и код') && !titles.some((title) => /покер/i.test(title));
    });
    const listText = await page.locator('#ls-list').evaluate((node) => node.textContent);
    assert.match(listText, /DevOps и код/);
    assert.equal(listText.includes('Покер'), false);
    await page.click('#ls-list [data-ls-edit="2"]');
    await page.fill('#g-ls-title', 'DevOps и автоматизация');
    await page.selectOption('#g-ls-pr', '1');
    await page.click('#g-ls-ok');
    await page.waitForFunction(async () => {
      const fresh = await (await fetch('/api/state')).json();
      return fresh.settings.ladder.some((item) => item.title === 'DevOps и автоматизация' && item.priority === 1);
    });
    await page.evaluate(() => localStorage.removeItem('gornilo-token'));
    const before = await page.evaluate(async () => (await fetch('/api/state')).json());
    await page.click('#ls-list [data-ls-add="1"]');
    await page.fill('#g-ls-title', 'Не должно сохраниться');
    await page.click('#g-ls-ok');
    await page.waitForFunction(() => {
      const err = document.getElementById('g-ls-err');
      const toast = document.getElementById('live-toast-text');
      return (err && err.textContent.includes('не сохранено')) || (toast && toast.textContent.includes('не сохранено'));
    });
    const after = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.deepEqual(after.settings.ladder, before.settings.ladder);
    assert.equal(after.settings.enabled, false);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('лента: без внутренних прокруток, колонки и закреплённая панель', async (t) => {
  if (!chromium || !chromePath()) {
    t.skip('нет Chrome или playwright-core');
    return;
  }
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    keeperMs: 60 * 60 * 1000,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  const long = Array.from({ length: 18 }, (_, index) => `Строка разбора ${index + 1}. Длинная идея занимает место и уходит вниз по странице.`).join(' ');
  await app.store.update((draft) => {
    const row = idea('long-idea', 'queue', 'Длинная идея для проверки ленты без обрезки заголовка', 'science', '', 'Карьера');
    row.essence = long;
    row.analysis = long;
    draft.ideas.push(row);
    draft.settings.enabled = false;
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
  const shot = '/opt/cursor/artifacts';
  fs.mkdirSync(shot, { recursive: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('gornilo-token', 'test-token');
      localStorage.setItem('gornilo-help-seen', '1');
    });
    const sizes = [[1366, 650], [1920, 950], [390, 800]];
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#g-sources .nm');
      await page.waitForSelector('#dlg .g-card b');
      await page.screenshot({ path: `${shot}/fit-${width}-top.png` });
      await page.screenshot({ path: `${shot}/fit-${width}-full.png`, fullPage: true });
      const audit = await page.evaluate(() => {
        const bad = [];
        document.querySelectorAll('body *').forEach((node) => {
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.visibility === 'hidden') return;
          const mode = `${style.overflow} ${style.overflowX} ${style.overflowY}`;
          if (!/auto|scroll/.test(mode)) return;
          if (node.scrollHeight > node.clientHeight + 2) {
            bad.push(`${node.id || node.className || node.tagName}`.slice(0, 80));
          }
        });
        const boxes = ['#g-livebar', '#stage', '#gx-ov', '#pult', '#card'].map((sel) => {
          const node = document.querySelector(sel);
          if (!node) return null;
          const box = node.getBoundingClientRect();
          return { sel, x: box.x, y: box.y, w: box.width, h: box.height };
        }).filter(Boolean);
        const titles = [...document.querySelectorAll('#dlg .g-body b, #g-sources .nm')].map((node) => getComputedStyle(node).textOverflow);
        return {
          bad: bad.slice(0, 8),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          wide: [...document.body.querySelectorAll('*')].map((node) => ({ w: node.scrollWidth, id: node.id, cls: String(node.className).slice(0, 40) })).sort((a, b) => b.w - a.w).slice(0, 3),
          titles,
          inputs: (document.querySelector('#g-sources') || { getBoundingClientRect: () => ({ width: 0 }) }).getBoundingClientRect().width,
          stage: (document.querySelector('#stage') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height,
          bar: (document.querySelector('#g-livebar') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height,
          boxes,
        };
      });
      assert.deepEqual(audit.bad, [], `внутренний скролл на ${width}: ${audit.bad.join(', ')}`);
      assert.ok(audit.overflow <= 2, `горизонтальный скролл ${audit.overflow} на ${width} ${JSON.stringify(audit.wide)}`);
      assert.ok(audit.titles.every((item) => item !== 'ellipsis'), `обрезка заголовков на ${width}`);
      assert.ok(audit.stage >= 380 && audit.stage <= 450, `анимация ${audit.stage} на ${width}`);
      assert.ok(audit.bar <= 52, `шапка ${audit.bar} на ${width}`);
      if (width === 1366) assert.ok(audit.inputs >= 340, `входы ${audit.inputs}`);
      const overlap = (left, right) => left.x < right.x + right.w - 1 && left.x + left.w > right.x + 1 && left.y < right.y + right.h - 1 && left.y + left.h > right.y + 1;
      for (let i = 0; i < audit.boxes.length; i += 1) {
        for (let j = i + 1; j < audit.boxes.length; j += 1) {
          assert.equal(overlap(audit.boxes[i], audit.boxes[j]), false, `${audit.boxes[i].sel} / ${audit.boxes[j].sel} на ${width}`);
        }
      }
    }
    await page.setViewportSize({ width: 1366, height: 650 });
    await page.locator('#g-sources').screenshot({ path: `${shot}/fit-1366-inputs.png` });
    await page.click('#dlg .g-card');
    await page.waitForSelector('#gx-pg .pg-dock');
    await page.screenshot({ path: `${shot}/fit-1366-open.png` });
    await page.evaluate(() => {
      const pitch = document.querySelector('#gx-pg .pg-scroll');
      window.scrollTo(0, Math.max(0, pitch.getBoundingClientRect().top + window.scrollY - 40));
    });
    await page.waitForTimeout(200);
    const stuck = await page.locator('#gx-pg .pg-dock').evaluate((node) => {
      const box = node.getBoundingClientRect();
      return { bottom: box.bottom, height: window.innerHeight, top: box.top };
    });
    assert.ok(Math.abs(stuck.bottom - stuck.height) < 16, `панель ${stuck.top}/${stuck.bottom}`);
    await page.screenshot({ path: `${shot}/fit-1366-mid.png` });
  } finally {
    await browser.close();
    await app.close();
  }
});
