const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStore } = require('../lib/store');
const { runCycle } = require('../lib/pipeline');
const { isNearDuplicate } = require('../lib/novelty');
const { parseFeed, parseMoex, isPublicHttp } = require('../lib/feeds');
const { nextRunAt, formatMskHour, parseBrainSchedule } = require('../lib/schedule');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gornilo-'));
  return path.join(dir, 'state.json');
}

test('ближайший запуск внешнего мозга — нечётные часы 9–23 МСК', () => {
  assert.deepEqual(parseBrainSchedule(''), [9, 11, 13, 15, 17, 19, 21, 23]);
  assert.deepEqual(parseBrainSchedule('11, 9, 11'), [9, 11]);
  const at1544 = nextRunAt(new Date('2026-12-15T12:44:00Z'));
  assert.equal(at1544.toISOString(), '2026-12-15T14:00:00.000Z');
  assert.equal(formatMskHour(at1544), '17:00');
  const after23 = nextRunAt(new Date('2026-12-15T20:30:00Z'));
  assert.equal(after23.toISOString(), '2026-12-16T06:00:00.000Z');
  assert.equal(formatMskHour(after23), '09:00');
  const morning = nextRunAt(new Date('2026-12-15T05:00:00Z'));
  assert.equal(formatMskHour(morning), '09:00');
  const exact = nextRunAt(new Date('2026-12-15T08:00:00.000Z'));
  assert.equal(exact.toISOString(), '2026-12-15T08:00:00.000Z');
  assert.equal(formatMskHour(exact), '11:00');
});

test('новизна ловит близкий повтор и пропускает другую тему', () => {
  const existing = [{ title: 'Карьерный ход из статьи', essence: 'Одна строка в резюме про разбор свежей статьи' }];
  assert.equal(isNearDuplicate({
    title: 'Карьерный ход из статьи',
    essence: 'Одна строка в резюме про разбор свежей статьи про альфу',
  }, existing), true);
  assert.equal(isNearDuplicate({
    title: 'Ночной разбор колоды для покера',
    essence: 'Считать ауты отдельно от настроения стола',
  }, existing), false);
});

test('лента и мосбиржа разбираются, внутренний адрес нет', () => {
  const feed = parseFeed('<rss><item><title><![CDATA[Альфа &amp; бета]]></title><link>https://example.com/a</link><description>текст</description></item></rss>');
  assert.equal(feed[0].title, 'Альфа & бета');
  assert.equal(feed[0].url, 'https://example.com/a');
  const moex = parseMoex(JSON.stringify({
    securities: { columns: ['SECID', 'SHORTNAME'], data: [['SBER', 'Сбербанк']] },
  }));
  assert.equal(moex[0].title, 'SBER Сбербанк');
  assert.match(moex[0].url, /SBER/);
  assert.equal(isPublicHttp('http://127.0.0.1/x'), false);
  assert.equal(isPublicHttp('http://169.254.169.254/'), false);
  assert.equal(isPublicHttp('https://example.com/a'), true);
});

test('внутренняя нейросеть кладёт питч в очередь', async () => {
  const store = await openStore({ databaseUrl: '', dataFile: tmpFile() });
  await store.update((draft) => {
    for (const input of draft.settings.inputs) input.enabled = input.id === 'networks';
  });
  const llm = {
    configured: true,
    model: 'fake',
    async chat({ purpose }) {
      if (purpose === 'brainstorm') return '[{"title":"Абсурдный ночной стенд","spark":"Раз в неделю разбирать один отказ деплоя как партию"}]';
      if (purpose === 'cross') return '[{"title":"Разбор отказа как партия","spark":"Смотреть деплой так же спокойно, как раздачу","ladderId":"devops","sourceTitles":["Свободный поиск"]}]';
      if (purpose === 'judge') return '[{"title":"Разбор отказа как партия","verdict":"pass","scores":{"novelty":4,"usefulness":5,"feasibility":4,"fit":4,"firstStep":5},"reason":"Есть польза для карьеры и один понятный шаг на ближайший вечер."}]';
      return '[{"title":"Разбор отказа как партия","essence":"Один отказ деплоя разбирается как одна раздача: факт, решение, исход.","task":"DevOps-карьера и удалёнка","analysis":"Так копится свой журнал, а не чужие советы.","pros":"Мало времени","cons":"Нужна честность","projects":"Карьера","firstStep":"Записать последний отказ в три строки."}]';
    },
  };
  try {
    const result = await runCycle({ store, llm, emit: async () => {}, maxCalls: 8 });
    assert.equal(result.queued, 1);
    const idea = store.read().ideas.find((item) => item.status === 'queue');
    assert.match(idea.essence, /раздача/);
    assert.match(idea.firstStep, /отказ/);
    assert.equal(idea.task.includes('DevOps'), true);
    assert.equal(idea.scores.novelty, 4);
    assert.equal(idea.scores.fit, 4);
  } finally {
    await store.close();
  }
});
