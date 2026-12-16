// Один цикл: источники -> зёрна -> скрещивание по лестнице -> судья -> редактор.

const { focusedLadder, newId, clipText, trimIdeas } = require('./defaults');
const { isNearDuplicate } = require('./novelty');
const { fetchPublic, parseFeed, parseMoex, isPublicHttp } = require('./feeds');
const { parseJson, asList } = require('./llm');
const { publicError } = require('./store');

const DIVERSITY_TEXT = {
  close: 'Сочетай близкие по смыслу зёрна. Абсурд не нужен.',
  mixed: 'Смешивай соседние области так, чтобы связка объяснялась.',
  incompatible: 'Скрещивай далёкие и на вид несовместимые зёрна. Абсурд допустим, если из него есть первый шаг.',
};

const OWNER = 'Хозяин ведёт линии: DevOps и удалёнка, трейдинг на Мосбирже, покер, военная служба, свой бизнес, новый проект.';

function norm(value) {
  return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

function scoresOf(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const pick = (key) => {
    const number = Number(source[key]);
    if (!Number.isFinite(number)) return null;
    return Math.max(1, Math.min(5, Math.round(number)));
  };
  return {
    novelty: pick('novelty'),
    usefulness: pick('usefulness'),
    feasibility: pick('feasibility'),
    fit: pick('fit'),
    firstStep: pick('firstStep'),
  };
}

function verdictOf(value) {
  const text = String(value || '').toLowerCase();
  if (text.includes('pass') || text.includes('остав') || text === 'ok') return 'pass';
  if (text.includes('rework') || text.includes('передел')) return 'rework';
  return 'slag';
}

async function collectInput(input, state, fetchFn, emit) {
  if (!input.enabled) return [];
  if (input.id === 'networks') {
    return [{
      inputId: 'networks',
      title: 'Свободный поиск',
      url: '',
      summary: input.caption || 'Придумай идеи сам, включая абсурдные.',
    }];
  }
  if (input.id === 'ownerIdeas') {
    return (state.ideas || [])
      .filter((idea) => idea && idea.fromOwner === true && idea.status !== 'archive')
      .slice(-12)
      .map((idea) => ({
        inputId: 'ownerIdeas',
        title: idea.title || 'Идея Арсения',
        url: '',
        summary: idea.essence || idea.title || '',
      }));
  }
  if (input.id === 'notes') {
    return (state.notes || []).slice(-10).map((note) => ({
      inputId: 'notes',
      title: 'Заметка хозяина',
      url: '',
      summary: note.text,
    }));
  }
  if (input.id === 'literature') {
    return (input.sources || []).map((source) => ({
      inputId: 'literature',
      title: source.title,
      url: '',
      summary: source.note || '',
    })).filter((item) => item.summary);
  }

  const found = [];
  await Promise.all((input.sources || []).map(async (source) => {
    if (!source.url) return;
    if (!isPublicHttp(source.url)) {
      await emit({ type: 'fetch', message: `${input.title}: «${source.title}» пропущен, адрес не публичный.` });
      return;
    }
    try {
      const response = await fetchPublic(source.url, fetchFn);
      if (!response.ok) throw new Error(`ответ ${response.status}`);
      const text = (await response.text()).slice(0, 500000);
      const parsed = source.url.includes('iss.moex.com') ? parseMoex(text) : parseFeed(text);
      const items = parsed.slice(0, 4).map((item) => ({
        inputId: input.id,
        title: item.title,
        url: item.url || source.url,
        summary: item.summary || '',
        source: source.title,
      }));
      found.push(...items);
      await emit({ type: 'fetch', message: `${input.title}: «${source.title}» — ${items.length} шт.` });
    } catch (err) {
      await emit({ type: 'fetch', message: `${input.title}: «${source.title}» не открылся (${publicError(err)}).` });
    }
  }));
  return found;
}

function materialBlock(items) {
  return items.slice(0, 4).map((item) => {
    const link = item.url ? ` ${item.url}` : '';
    return `- ${item.title}.${link} ${clipText(item.summary, 280)}`;
  }).join('\n');
}

function tasteText(ideas) {
  const rows = (ideas || []).filter((idea) => idea.decision).slice(-12);
  if (!rows.length) return 'Хозяин ещё не оставлял решений.';
  return rows.map((idea) => `${idea.decision}: «${idea.title}». ${idea.comment || ''}`.trim()).join('\n');
}

function linksFor(row, grains) {
  const wanted = new Set((row.sourceTitles || []).map(norm));
  const links = [];
  const push = (link) => {
    if (!link || !link.url || !isPublicHttp(link.url)) return;
    if (links.some((item) => item.url === link.url)) return;
    links.push({ title: link.title || link.url, url: link.url });
  };
  for (const grain of grains) {
    const hit = wanted.has(norm(grain.title)) || (grain.urls || []).some((link) => wanted.has(norm(link.title)));
    if (wanted.size && !hit) continue;
    for (const link of grain.urls || []) push(link);
  }
  if (!links.length) {
    for (const grain of grains) for (const link of grain.urls || []) push(link);
  }
  return links.slice(0, 6);
}

function findRow(list, title, index) {
  const exact = (list || []).find((row) => row && norm(row.title) === norm(title));
  if (exact) return exact;
  return list && list[index] ? list[index] : null;
}

async function runCycle(ctx) {
  const { store, llm, emit, fetchImpl, maxCalls } = ctx;
  const limit = Number.isFinite(maxCalls) ? maxCalls : 6;
  await emit({ type: 'cycle', message: 'Цикл начат.' });
  const state = store.read();
  const settings = state.settings;
  const materials = [];
  for (const input of settings.inputs) {
    if (!input.enabled) continue;
    const got = await collectInput(input, state, fetchImpl, emit);
    materials.push(...got);
    if (!got.length && input.id !== 'networks') {
      await emit({ type: 'fetch', message: `${input.title}: свежих материалов нет.` });
    }
  }

  const focus = focusedLadder(settings);
  if (!focus.length) {
    await emit({ type: 'focus', message: 'В фокусе лестницы нет пунктов. Вызовы нейросети не трачу.' });
    await finish(store, state.meta.inputCursor, null);
    await emit({ type: 'done', message: 'Цикл закончен.' });
    return { ok: true, queued: 0 };
  }
  if (!llm || !llm.configured) {
    await emit({ type: 'llm', message: 'Нет ключа нейросети. Генерация пропущена.' });
    await finish(store, state.meta.inputCursor, null);
    await emit({ type: 'done', message: 'Цикл закончен.' });
    return { ok: true, queued: 0, missingKey: true };
  }

  let calls = 0;
  let limitTold = false;
  async function call(purpose, system, user, judge) {
    if (calls >= limit) {
      if (!limitTold) {
        limitTold = true;
        await emit({ type: 'limit', message: `Лимит вызовов за цикл: ${limit}.` });
      }
      return null;
    }
    calls += 1;
    try {
      const text = await llm.chat({ purpose, system, user, judge: Boolean(judge) });
      return parseJson(text);
    } catch (err) {
      await emit({ type: 'llm', message: `Вызов «${purpose}» не удался: ${publicError(err)}` });
      return null;
    }
  }

  const withStuff = settings.inputs.filter((input) => input.enabled && materials.some((item) => item.inputId === input.id));
  const budget = Math.max(0, limit - Math.min(3, limit));
  const cursor = withStuff.length ? (state.meta.inputCursor || 0) % withStuff.length : 0;
  const chosen = [];
  for (let i = 0; i < withStuff.length && chosen.length < budget; i += 1) {
    chosen.push(withStuff[(cursor + i) % withStuff.length]);
  }

  const grains = [];
  for (const input of chosen) {
    const pack = materials.filter((item) => item.inputId === input.id).slice(0, 4);
    const parsed = await call(
      'brainstorm',
      'Ты генератор сырых идей. Ответь только JSON-массивом до 4 объектов {"title","spark"}. Язык русский. Не отбрасывай тему из-за лестницы задач: лестница здесь не применяется. Не выдумывай ссылки и цитаты.',
      `Вход «${input.title}». ${input.caption}\n${materialBlock(pack)}`,
    );
    const list = asList(parsed).slice(0, 4);
    for (const row of list) {
      if (!row || !row.title) continue;
      grains.push({
        title: clipText(row.title, 140),
        spark: clipText(row.spark, 400),
        inputId: input.id,
        urls: pack.filter((item) => item.url).slice(0, 3).map((item) => ({ title: item.title, url: item.url })),
      });
    }
    await emit({ type: 'grain', message: `${input.title}: зёрен ${list.length}.` });
  }

  const returning = (state.ideas || []).filter((idea) => ['puzzle', 'later', 'rework'].includes(idea.status)).slice(-8);
  for (const idea of returning) {
    grains.push({
      title: idea.title,
      spark: clipText(idea.essence || idea.reason || '', 400),
      inputId: 'return',
      urls: Array.isArray(idea.links) ? idea.links : [],
      returning: true,
    });
  }
  const nextCursor = withStuff.length ? (cursor + chosen.length) % withStuff.length : 0;
  if (!grains.length) {
    await emit({ type: 'grain', message: 'Зёрен нет, скрещивание пропущено.' });
    await finish(store, nextCursor, null);
    await emit({ type: 'done', message: 'Цикл закончен.' });
    return { ok: true, queued: 0 };
  }

  const diversity = DIVERSITY_TEXT[settings.diversity] || DIVERSITY_TEXT.mixed;
  const crossParsed = await call(
    'cross',
    `Ты скрещиваешь зёрна из разных входов. Ответь только JSON-массивом до 5 объектов {"title","spark","ladderId","sourceTitles":[]}. ladderId — один из данных id. sourceTitles — названия использованных материалов. ${diversity} Не копируй отложенные идеи дословно. Лестница сужает только это скрещивание, не источники.`,
    `Лестница:\n${focus.map((item) => `- ${item.id} | ${item.kind} | ${item.title}`).join('\n')}\n\nЗёрна:\n${grains.map((grain) => `- ${grain.title} [${grain.inputId}] ${grain.spark}`).join('\n')}`,
  );
  let crossed = asList(crossParsed).slice(0, 5).filter((row) => row && row.title).map((row) => ({
    title: clipText(row.title, 140),
    spark: clipText(row.spark, 500),
    ladderId: focus.some((item) => item.id === row.ladderId) ? row.ladderId : focus[0].id,
    sourceTitles: Array.isArray(row.sourceTitles) ? row.sourceTitles.map((title) => clipText(title, 160)).filter(Boolean) : [],
  }));
  const known = store.read().ideas;
  const fresh = [];
  let dupes = 0;
  for (const row of crossed) {
    if (isNearDuplicate(row, known.concat(fresh))) {
      dupes += 1;
      continue;
    }
    fresh.push(row);
  }
  crossed = fresh;
  if (dupes) await emit({ type: 'novelty', message: `Новизна отбросила ${dupes} повтор(ов).` });
  await emit({ type: 'cross', message: `Скрещивание: ${crossed.length} идей. Разнообразие: ${diversityLabel(settings.diversity)}.` });
  if (!crossed.length) {
    await finish(store, nextCursor, null);
    await emit({ type: 'done', message: 'Цикл закончен.' });
    return { ok: true, queued: 0 };
  }

  const judgedRaw = await call(
    'judge',
    `Ты судья идей. Ответь только JSON-массивом {"title","verdict","scores","reason"}. verdict: pass, slag или rework. scores: novelty, usefulness, feasibility, fit, firstStep — целые от 1 до 5. reason — полный разбор на русском, не короче двух предложений. Критерии: новизна, польза хозяину, выполнимость, соответствие его профилю, ясность первого шага. ${OWNER} Вкус хозяина учти и не пропускай то, от чего он уже отказался.`,
    `Вкус:\n${tasteText(known)}\n\nИдеи:\n${crossed.map((row) => `- ${row.title}: ${row.spark}`).join('\n')}`,
    true,
  );
  const judged = asList(judgedRaw);
  const passed = [];
  const created = [];
  const now = new Date().toISOString();
  let slagCount = 0;
  let reworkCount = 0;
  for (let index = 0; index < crossed.length; index += 1) {
    const row = crossed[index];
    const judge = findRow(judged, row.title, index) || {};
    const verdict = verdictOf(judge.verdict);
    const reason = clipText(judge.reason, 2000) || 'Судья не написал причину.';
    const ladder = focus.find((item) => item.id === row.ladderId) || focus[0];
    const base = {
      id: newId(),
      title: row.title,
      essence: row.spark,
      task: ladder.title,
      analysis: '',
      pros: '',
      cons: '',
      projects: '',
      firstStep: '',
      links: linksFor(row, grains),
      scores: scoresOf(judge.scores),
      reason,
      comment: '',
      decision: '',
      ladderId: ladder.id,
      inputs: [...new Set(grains.map((grain) => grain.inputId).filter((id) => id !== 'return'))],
      createdAt: now,
      updatedAt: now,
    };
    if (verdict === 'pass') {
      passed.push({ row, base });
    } else if (verdict === 'rework') {
      reworkCount += 1;
      created.push({ ...base, status: 'rework', decision: '' });
    } else {
      slagCount += 1;
      created.push({ ...base, status: 'slag' });
    }
  }
  await emit({ type: 'judge', message: `Отсев: к редактору ${passed.length}, в шлак ${slagCount}, на переделку ${reworkCount}.` });

  let edited = [];
  if (passed.length) {
    const editorRaw = await call(
      'editor',
      `Ты редактор. Ответь только JSON-массивом {"title","essence","task","analysis","pros","cons","projects","firstStep"}. Пиши простым русским. essence — суть в двух-трёх предложениях. task — какую задачу лестницы это решает. analysis — короткий разбор. pros и cons — строки. projects — где применить. firstStep — одно действие на сегодня. Ссылки не добавляй. ${OWNER}`,
      passed.map((item) => `- ${item.base.title}: ${item.base.essence}. Задача: ${item.base.task}`).join('\n'),
    );
    edited = asList(editorRaw);
  }
  let queued = 0;
  passed.forEach((item, index) => {
    const editor = findRow(edited, item.base.title, index) || {};
    queued += 1;
    created.push({
      ...item.base,
      status: 'queue',
      title: clipText(editor.title, 140) || item.base.title,
      essence: clipText(editor.essence, 800) || item.base.essence,
      task: clipText(editor.task, 200) || item.base.task,
      analysis: clipText(editor.analysis, 800),
      pros: clipText(editor.pros, 400),
      cons: clipText(editor.cons, 400),
      projects: clipText(editor.projects, 400),
      firstStep: clipText(editor.firstStep, 400),
    });
  });
  if (passed.length) {
    await emit({ type: 'editor', message: edited.length ? `Редактор оформил ${queued} идей.` : 'Редактор не ответил, в очередь положен черновик скрещивания.' });
  }

  await store.update((draft) => {
    draft.ideas.push(...created);
    draft.ideas = trimIdeas(draft.ideas);
  });
  await finish(store, nextCursor, null);
  await emit({ type: 'done', message: `Цикл закончен. В очередь: ${queued}.` });
  return { ok: true, queued };
}

function diversityLabel(value) {
  if (value === 'close') return 'близкие';
  if (value === 'incompatible') return 'несовместимые';
  return 'смешанные';
}

async function finish(store, inputCursor, lastError) {
  await store.update((draft) => {
    draft.meta.ticks += 1;
    draft.meta.lastAt = new Date().toISOString();
    draft.meta.lastError = lastError;
    draft.meta.inputCursor = inputCursor;
    draft.meta.running = false;
  });
}

module.exports = { runCycle, collectInput, diversityLabel };
