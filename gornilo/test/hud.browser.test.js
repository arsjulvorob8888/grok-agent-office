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

test('HUD v17 показывает живую очередь и решение', { skip: !chromePath() || !chromium }, async () => {
  const errors = [];
  const app = await createApp({
    databaseUrl: '',
    dataFile: tmpFile(),
    token: 'test-token',
    replayDelay: 0,
    llm: { configured: false, model: null, message: 'нет ключа нейросети' },
  });
  await app.store.update((draft) => {
    draft.ideas.push({
      id: 'live-pitch',
      status: 'queue',
      title: 'Живой питч про резюме',
      essence: 'Суть живого питча для проверки экрана',
      task: 'DevOps-карьера и удалёнка',
      analysis: 'Разбор живой идеи',
      pros: 'Можно сделать вечером',
      cons: 'Нужен час',
      projects: 'Карьера',
      firstStep: 'Открыть резюме',
      links: [],
      reason: '',
      comment: '',
      decision: '',
      ladderId: 'devops',
      inputs: ['science'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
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
    await page.addInitScript(() => localStorage.setItem('gornilo-token', 'test-token'));
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => {
      const node = document.getElementById('c-t');
      return node && node.textContent.includes('Живой питч про резюме');
    }, null, { timeout: 15000 });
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
