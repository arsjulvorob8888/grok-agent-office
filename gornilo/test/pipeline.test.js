const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStore } = require('../lib/store');
const { runCycle } = require('../lib/pipeline');
const { isNearDuplicate } = require('../lib/novelty');
const { parseFeed, parseMoex, isPublicHttp } = require('../lib/feeds');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gornilo-'));
  return path.join(dir, 'state.json');
}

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
  } finally {
    await store.close();
  }
});
