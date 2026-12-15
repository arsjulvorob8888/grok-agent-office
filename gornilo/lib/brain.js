// Внешний мозг: пакет работы и приём готового цикла. Сеть модели отсюда не вызывается.

const { focusedLadder, newId, clipText } = require('./defaults');
const { isNearDuplicate } = require('./novelty');
const { isPublicHttp } = require('./feeds');
const { collectInput, diversityLabel } = require('./pipeline');
const { scheduleAfterCycle } = require('./keeper');

const DECISION_LABEL = {
  ready: 'Оставить',
  puzzle: 'Пазл',
  later: 'Отложить',
  rework: 'НА ДОРАБОТКУ',
  archive: 'Отказ',
};

const MOVE_LABEL = {
  queue: 'Ждут решения',
  ready: 'Оставить',
  puzzle: 'Пазл',
  later: 'Отложить',
  rework: 'НА ДОРАБОТКУ',
  slag: 'ШЛАК',
  archive: 'Отказ',
};

const FOLDER_LABEL = {
  puzzle: 'Пазлы',
  later: 'Отложенные',
  rework: 'НА ДОРАБОТКУ',
};

const SCORE_KEYS = ['novelty', 'usefulness', 'feasibility', 'fit', 'firstStep'];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function norm(value) {
  return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

function asArray(body, key) {
  if (body[key] === undefined) return [];
  if (!Array.isArray(body[key])) {
    throw new HttpError(400, `Поле ${key} должно быть массивом.`);
  }
  return body[key];
}

function scoresOf(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const scores = {};
  for (const key of SCORE_KEYS) {
    if (source[key] === undefined || source[key] === null || source[key] === '') {
      scores[key] = null;
      continue;
    }
    const number = Number(source[key]);
    if (!Number.isFinite(number)) {
      throw new HttpError(400, `Оценка ${key} должна быть числом от 1 до 5.`);
    }
    scores[key] = Math.max(1, Math.min(5, Math.round(number)));
  }
  return scores;
}

function verdictOf(value) {
  const text = String(value || '').toLowerCase();
  if (text === 'pass' || text === 'ok') return 'pass';
  if (text === 'queue') return 'queue';
  if (text === 'ready') return 'ready';
  if (text === 'puzzle') return 'puzzle';
  if (text === 'later') return 'later';
  if (text === 'rework') return 'rework';
  if (text === 'slag' || text === 'reject') return 'slag';
  return '';
}

function improvesOf(raw) {
  const rows = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const out = [];
  for (const row of rows) {
    if (typeof row === 'string') {
      const text = clipText(row, 200);
      if (text) out.push({ id: '', text });
    } else if (row && typeof row === 'object') {
      const id = clipText(row.id || '', 80);
      const text = clipText(row.text || row.title || '', 200);
      if (id || text) out.push({ id, text });
    }
    if (out.length >= 8) break;
  }
  return out;
}

function improvesText(idea) {
  return (idea && idea.improves || []).map((item) => item.text || item.id).filter(Boolean).join(', ');
}

function pendingOwnerSeeds(state) {
  return (state && state.ownerSeeds || []).filter((row) => row && row.id && !row.consumedAt).slice(0, 20).map((row) => ({
    id: row.id,
    text: row.text || '',
    at: row.at || '',
    from: 'owner',
  }));
}

function ownerLocked(idea) {
  if (!idea || idea.status === 'archive') return false;
  if (idea.status === 'rework') return false;
  return idea.decidedBy === 'owner' || (idea.decidedBy !== 'brain' && Boolean(idea.decision));
}

function isOwnerTaste(idea) {
  if (!idea || idea.decidedBy === 'brain') return false;
  if (idea.decidedBy === 'owner') return true;
  return Boolean(idea.decision) && Boolean(DECISION_LABEL[idea.status]);
}

function allowedSet(urls) {
  return new Set((urls || []).filter((url) => isPublicHttp(url)));
}

function cleanLinks(links, allowed, warnings, title) {
  const out = [];
  for (const link of Array.isArray(links) ? links : []) {
    const url = link && typeof link.url === 'string' ? link.url.trim() : '';
    if (!url) continue;
    if (!allowed.has(url)) {
      warnings.push(`Ссылка у «${title}» отброшена: её не было во входных материалах.`);
      continue;
    }
    if (out.some((item) => item.url === url)) continue;
    out.push({ title: clipText(link.title || url, 160), url });
    if (out.length >= 6) break;
  }
  return out;
}

let openDelivery = null;

function packageStillOpen(brain) {
  if (!brain || !brain.cycleId) return false;
  const at = Date.parse(brain.at);
  return Number.isFinite(at) && Date.now() - at < 20 * 60 * 1000;
}

async function buildPackage(args) {
  const open = args.store.read().meta && args.store.read().meta.brain;
  if (packageStillOpen(open) && openDelivery && openDelivery.cycleId === open.cycleId && openDelivery.body) {
    return openDelivery.body;
  }
  if (openDelivery && openDelivery.pending) return openDelivery.pending;
  const pending = deliverPackage(args).then((body) => {
    openDelivery = { cycleId: body.cycleId, body, pending: null };
    return body;
  }).catch((error) => {
    openDelivery = null;
    throw error;
  });
  openDelivery = { cycleId: null, body: null, pending };
  return pending;
}

async function deliverPackage({ store, fetchImpl }) {
  const state = store.read();
  const settings = state.settings;
  const inputs = [];
  const urls = [];
  for (const input of settings.inputs) {
    if (!input.enabled) continue;
    const errors = [];
    const raw = await collectInput(input, state, fetchImpl, async (event) => {
      if (event && event.message && /не открылся|пропущен/.test(event.message)) errors.push(event.message);
    });
    const items = raw.slice(0, 12).map((item) => ({
      title: clipText(item.title, 180),
      url: item.url || '',
      summary: clipText(item.summary, 400),
      source: item.source || input.title,
    }));
    for (const item of items) if (item.url) urls.push(item.url);
    inputs.push({
      id: input.id,
      title: input.title,
      caption: input.caption,
      items,
      errors,
    });
  }

  const loopBack = (state.ideas || []).filter((idea) => ['puzzle', 'later', 'rework'].includes(idea.status)).slice(-12).map((idea) => {
    const links = Array.isArray(idea.links) ? idea.links.filter((link) => link && isPublicHttp(link.url)) : [];
    for (const link of links) urls.push(link.url);
    return {
      id: idea.id,
      folder: idea.status,
      folderLabel: FOLDER_LABEL[idea.status],
      title: idea.title,
      essence: idea.essence || '',
      comment: idea.comment || '',
      missing: idea.missing || '',
      improves: Array.isArray(idea.improves) ? idea.improves : [],
      links,
    };
  });

  const taste = (state.ideas || []).filter(isOwnerTaste).slice(-12).map((idea) => ({
    decision: idea.decision || DECISION_LABEL[idea.status],
    status: idea.status,
    title: idea.title,
    comment: idea.comment || '',
  }));
  const tasteText = taste.length
    ? taste.map((row) => `${row.decision}: «${row.title}». ${row.comment}`.trim()).join('\n')
    : 'Хозяин ещё не оставлял решений.';
  const rework = (state.ideas || []).filter((idea) => idea.status === 'rework').slice(-12).map((idea) => ({
    id: idea.id,
    title: idea.title,
    essence: idea.essence || '',
    comment: idea.comment || '',
    reworkNote: idea.reworkNote || idea.comment || '',
    decidedBy: idea.decidedBy || '',
    links: Array.isArray(idea.links) ? idea.links.filter((link) => link && isPublicHttp(link.url)) : [],
  }));
  const ownerNotes = (state.ideas || []).filter((idea) => {
    const edits = (idea.ownerEdits || []).filter((row) => !row.by || row.by === 'owner');
    return edits.length || (idea.comments && idea.comments.length) || idea.reworkNote || (idea.decidedBy === 'owner' && idea.comment);
  }).slice(-20).map((idea) => ({
    id: idea.id,
    title: idea.title,
    status: idea.status,
    comment: idea.comment || '',
    reworkNote: idea.reworkNote || '',
    comments: (idea.comments || []).slice(-5),
    edits: (idea.ownerEdits || []).filter((row) => !row.by || row.by === 'owner').slice(-8),
  }));
  const knownTitles = [...new Set((state.ideas || []).map((idea) => idea.title).filter(Boolean))].slice(-300);
  const focused = focusedLadder(settings);
  const open = state.meta && state.meta.brain;
  const openedAt = open && Date.parse(open.at);
  const keep = Boolean(open && open.cycleId && Number.isFinite(openedAt) && Date.now() - openedAt < 20 * 60 * 1000);
  const cycleId = keep ? open.cycleId : newId();
  let issued = cycleId;
  const uniqueUrls = [...new Set(urls)].slice(0, 200);
  await store.update((draft) => {
    const still = draft.meta.brain;
    const stillAt = still && Date.parse(still.at);
    const stillKeep = Boolean(still && still.cycleId && Number.isFinite(stillAt) && Date.now() - stillAt < 20 * 60 * 1000);
    if (stillKeep) {
      draft.meta.brain = { ...still, urls: uniqueUrls };
      issued = still.cycleId;
    } else {
      draft.meta.brain = { cycleId, at: new Date().toISOString(), urls: uniqueUrls };
      issued = cycleId;
    }
    draft.meta.requestedAt = null;
    draft.meta.thinking = false;
    draft.meta.lastWebhookAt = null;
    draft.meta.lastBrainAt = new Date().toISOString();
    const taken = new Date().toISOString();
    (draft.ownerSeeds || []).forEach((row) => {
      if (row && !row.consumedAt) row.consumedAt = taken;
    });
  });
  return {
    ok: true,
    mode: 'external',
    cycleId: issued,
    createdAt: new Date().toISOString(),
    diversity: settings.diversity,
    diversityLabel: diversityLabel(settings.diversity),
    focus: settings.focus,
    ladder: {
      level: (settings.ask && settings.ask.level) || 1,
      theme: (settings.ask && settings.ask.theme) || '',
      task: (settings.ask && settings.ask.task) || '',
      question: (settings.ask && settings.ask.question) || '',
    },
    ladderItems: (settings.ladder || []).map((item) => ({
      id: item.id,
      title: item.title,
      kind: item.kind || 'topic',
      priority: item.priority === 1 || item.priority === 3 ? item.priority : 2,
    })),
    focused,
    inputs,
    loopBack,
    rework,
    ownerNotes,
    ownerSeeds: pendingOwnerSeeds(state),
    corrections: Array.isArray(state.corrections) ? state.corrections.slice(-50) : [],
    taste,
    tasteText,
    knownTitles,
  };
}

async function applyResult({ store, body, emit, delayMs = 0 }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Нужен JSON-объект цикла.');
  }
  const keys = ['grains', 'crossings', 'verdicts', 'editor', 'pitches'];
  if (!keys.some((key) => body[key] !== undefined)) {
    throw new HttpError(400, 'Нужны массивы grains, crossings, verdicts, editor и pitches.');
  }
  const grains = asArray(body, 'grains').slice(0, 40);
  const crossings = asArray(body, 'crossings').slice(0, 20);
  const verdicts = asArray(body, 'verdicts').slice(0, 20);
  const editor = asArray(body, 'editor').slice(0, 20);
  const pitches = asArray(body, 'pitches').slice(0, 20);

  const state = store.read();
  const brain = state.meta && state.meta.brain;
  if (!brain || !brain.cycleId) {
    throw new HttpError(409, 'Нет открытого пакета. Сначала GET /api/brain/next.');
  }
  if (body.cycleId && body.cycleId !== brain.cycleId) {
    throw new HttpError(409, 'Пакет устарел. Запросите /api/brain/next снова.');
  }
  const allowed = allowedSet(brain.urls);
  const warnings = [];
  const ladderIds = new Set((state.settings.ladder || []).map((item) => item.id));
  const inputIds = new Set((state.settings.inputs || []).map((item) => item.id));
  const now = new Date().toISOString();
  const created = [];
  const updates = [];
  const placed = new Set();

  for (const row of verdicts) {
    if (!row || typeof row !== 'object' || !row.title) {
      warnings.push('Вердикт без названия пропущен.');
      continue;
    }
    const verdict = verdictOf(row.verdict);
    if (!verdict) {
      warnings.push(`Неизвестный вердикт у «${clipText(row.title, 80)}».`);
      continue;
    }
    if (verdict === 'pass' || verdict === 'queue') continue;
    const title = clipText(row.title, 140);
    const reason = clipText(row.reason, 2000);
    const written = clipText(row.missing, 400);
    const missing = written.length >= 3 ? written : clipText(row.reason, 400);
    const improves = improvesOf(row.improves);
    if (verdict === 'slag' && reason.length < 20) {
      warnings.push(`«${title}» не в шлак: нужна полная причина.`);
      continue;
    }
    if (verdict === 'puzzle' && !improves.length) {
      warnings.push(`«${title}» не в пазлы: не сказано, что идея улучшает.`);
      continue;
    }
    if (verdict === 'rework' && missing.length < 3) {
      warnings.push(`«${title}» не на доработку: не сказано, чего не хватает.`);
      continue;
    }
    const existing = findExisting(state.ideas, row);
    if (existing && ownerLocked(existing)) {
      warnings.push(`«${title}» не тронут: это решение хозяина.`);
      placed.add(norm(title));
      continue;
    }
    const scores = row.scores ? scoresOf(row.scores) : scoresOf(null);
    if (existing) {
      updates.push({
        id: existing.id,
        title,
        patch: {
          status: verdict,
          reason,
          missing: verdict === 'rework' ? missing : (existing.missing || ''),
          improves: verdict === 'puzzle' ? improves : (existing.improves || []),
          scores: row.scores ? scores : (existing.scores || scores),
          decidedBy: 'brain',
          decision: 'разложил мозг',
        },
      });
    } else {
      const idea = blankIdea({
        title,
        essence: clipText(row.spark || row.essence || '', 800),
        reason,
        missing: verdict === 'rework' ? missing : '',
        improves: verdict === 'puzzle' ? improves : [],
        scores,
        status: verdict,
        decidedBy: 'brain',
        decision: 'разложил мозг',
        ladderId: ladderIds.has(row.ladderId) ? row.ladderId : '',
        links: cleanLinks(row.links, allowed, warnings, title),
        now,
      });
      if (isNearDuplicate(idea, state.ideas.concat(created))) {
        warnings.push(`Повтор не записан: «${title}».`);
        continue;
      }
      created.push(idea);
    }
    placed.add(norm(title));
  }

  let queued = 0;
  for (const row of pitches) {
    if (!row || typeof row !== 'object') continue;
    const title = clipText(row.title, 140);
    const essence = clipText(row.essence, 800);
    if (!title || !essence) {
      warnings.push('Питч без названия или сути пропущен.');
      continue;
    }
    if (!ladderIds.has(row.ladderId)) {
      warnings.push(`«${title}»: пункта нет в списке хозяина.`);
      continue;
    }
    if (placed.has(norm(title))) {
      const fresh = created.find((idea) => norm(idea.title) === norm(title));
      const update = updates.find((item) => norm(item.title) === norm(title));
      const target = fresh || (update && update.patch);
      if (target) {
        target.essence = essence;
        target.task = clipText(row.task, 200);
        target.analysis = clipText(row.analysis, 800);
        target.pros = clipText(row.pros, 400);
        target.cons = clipText(row.cons, 400);
        target.projects = clipText(row.projects, 400);
        target.firstStep = clipText(row.firstStep, 400);
        const links = cleanLinks(row.links, allowed, warnings, title);
        if (links.length) target.links = links;
        if (row.scores) target.scores = scoresOf(row.scores);
        if (row.improves) {
          const extra = improvesOf(row.improves);
          if (extra.length) target.improves = extra;
        }
        if (row.missing) target.missing = clipText(row.missing, 400);
        if (Array.isArray(row.inputs)) {
          target.inputs = row.inputs.filter((id) => inputIds.has(id)).slice(0, 5);
        }
      }
      const mark = verdicts.find((item) => item && norm(item.title) === norm(title));
      const markVerdict = mark ? verdictOf(mark.verdict) : '';
      if (markVerdict === 'slag' || markVerdict === 'rework') {
        warnings.push(`«${title}» не попал в очередь: отсев его отклонил.`);
      }
      continue;
    }
    const passed = verdicts.find((item) => {
      const kind = item && verdictOf(item.verdict);
      return (kind === 'pass' || kind === 'queue') && norm(item.title) === norm(title);
    });
    const idea = blankIdea({
      title,
      essence,
      task: clipText(row.task, 200),
      analysis: clipText(row.analysis, 800),
      pros: clipText(row.pros, 400),
      cons: clipText(row.cons, 400),
      projects: clipText(row.projects, 400),
      firstStep: clipText(row.firstStep, 400),
      links: cleanLinks(row.links, allowed, warnings, title),
      scores: scoresOf((row.scores && typeof row.scores === 'object') ? row.scores : (passed && passed.scores)),
      ladderId: ladderIds.has(row.ladderId) ? row.ladderId : '',
      inputs: (Array.isArray(row.inputs) ? row.inputs : []).filter((id) => inputIds.has(id)).slice(0, 5),
      status: 'queue',
      now,
    });
    const edited = editor.find((item) => item && norm(item.title) === norm(title));
    if (edited) {
      idea.editorBefore = clipText(edited.before, 400);
      idea.editorAfter = clipText(edited.after, 400);
    }
    if (isNearDuplicate(idea, state.ideas.concat(created))) {
      warnings.push(`Повтор не записан: «${title}».`);
      continue;
    }
    created.push(idea);
    queued += 1;
  }

  await store.update((draft) => {
    for (const update of updates) {
      const idea = draft.ideas.find((item) => item.id === update.id && item.status !== 'archive');
      if (!idea || ownerLocked(idea)) continue;
      Object.assign(idea, update.patch);
      idea.updatedAt = now;
    }
    const out = body.ladderOut;
    if (out && typeof out === 'object' && !Array.isArray(out)) {
      const ask = draft.settings.ask || { level: 1, theme: '', task: '', question: '' };
      if (out.theme) ask.theme = clipText(out.theme, 400);
      if (out.task) ask.task = clipText(out.task, 400);
      if (out.question) ask.question = clipText(out.question, 400);
      const given = Number(out.level);
      if (Number.isInteger(given) && given >= 1 && given <= 6) ask.level = given;
      else if (ask.question) ask.level = 6;
      else if (ask.task) ask.level = Math.max(Number(ask.level) || 1, 5);
      draft.settings.ask = ask;
    }
    draft.ideas.push(...created);
    if (draft.ideas.length > 500) draft.ideas.splice(0, draft.ideas.length - 500);
    draft.meta.ticks += 1;
    draft.meta.lastAt = now;
    draft.meta.lastError = null;
    draft.meta.requestedAt = null;
    draft.meta.lastWebhookAt = null;
    draft.meta.lastBrainAt = now;
    delete draft.meta.brain;
    scheduleAfterCycle(draft, Date.parse(now));
  });

  const shown = created.concat(updates.map((item) => ({ title: item.title, ...item.patch })));
  const events = replayEvents({ grains, crossings, editor, created: shown, warnings });
  for (const event of events) {
    await emit(event);
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return {
    ok: true,
    queued,
    ready: shown.filter((idea) => idea.status === 'ready').length,
    puzzle: shown.filter((idea) => idea.status === 'puzzle').length,
    later: shown.filter((idea) => idea.status === 'later').length,
    slag: shown.filter((idea) => idea.status === 'slag').length,
    rework: shown.filter((idea) => idea.status === 'rework').length,
    dropped: warnings.filter((line) => line.startsWith('Повтор')).length,
    warnings,
  };
}

function pushCorrection(draft, row) {
  draft.corrections = Array.isArray(draft.corrections) ? draft.corrections : [];
  draft.corrections.push(row);
  if (draft.corrections.length > 50) draft.corrections.splice(0, draft.corrections.length - 50);
}

function rememberCorrection(draft, idea, to, why) {
  if (!idea || idea.status === to) return null;
  const note = clipText(why, 200);
  const fromBrain = idea.decidedBy === 'brain';
  const firstNote = idea.decidedBy !== 'owner' && note;
  if (!fromBrain && !firstNote) return null;
  const row = {
    pitchId: idea.id,
    title: idea.title || '',
    from: idea.status,
    to,
    comment: note,
    at: new Date().toISOString(),
  };
  pushCorrection(draft, row);
  return row;
}

function rememberClear(draft, idea, at) {
  if (!idea) return null;
  const row = {
    pitchId: idea.id,
    title: idea.title || '',
    from: idea.status,
    to: 'archive',
    comment: 'очищено хозяином, эти идеи не нужны',
    at,
  };
  pushCorrection(draft, row);
  return row;
}

function findExisting(ideas, row) {
  const open = (ideas || []).filter((idea) => idea.status !== 'archive');
  if (row.id) {
    const byId = open.find((idea) => idea.id === row.id);
    if (byId) return byId;
  }
  const title = norm(row.title);
  return open.find((idea) => norm(idea.title) === title) || null;
}

function blankIdea(fields) {
  return {
    id: newId(),
    status: fields.status,
    title: fields.title,
    essence: fields.essence || '',
    task: fields.task || '',
    analysis: fields.analysis || '',
    pros: fields.pros || '',
    cons: fields.cons || '',
    projects: fields.projects || '',
    firstStep: fields.firstStep || '',
    links: fields.links || [],
    scores: fields.scores || null,
    reason: fields.reason || '',
    missing: fields.missing || '',
    improves: fields.improves || [],
    comment: '',
    decision: fields.decision || '',
    decidedBy: fields.decidedBy || '',
    ladderId: fields.ladderId || '',
    inputs: fields.inputs || [],
    createdAt: fields.now,
    updatedAt: fields.now,
  };
}

function replayEvents({ grains, crossings, editor, created, warnings }) {
  const events = [{ type: 'cycle', message: 'Цикл внешнего мозга начат.' }];
  const byInput = new Map();
  for (const grain of grains) {
    if (!grain || !grain.title) continue;
    const key = clipText(grain.inputId, 40) || 'networks';
    if (!byInput.has(key)) byInput.set(key, []);
    byInput.get(key).push(clipText(grain.title, 80));
  }
  for (const [inputId, titles] of byInput) {
    events.push({ type: 'grain', message: `${inputId}: зёрен ${titles.length}. ${titles.join('; ')}` });
  }
  for (const row of crossings) {
    if (!row || !row.title) continue;
    const parents = Array.isArray(row.parents) ? row.parents.map((item) => clipText(item, 80)).filter(Boolean).slice(0, 6) : [];
    events.push({
      type: 'cross',
      message: parents.length
        ? `Скрещивание «${clipText(row.title, 80)}» из: ${parents.join(', ')}.`
        : `Скрещивание «${clipText(row.title, 80)}».`,
    });
  }
  for (const idea of created) {
    if (idea.status === 'slag') {
      events.push({ type: 'judge', message: `Шлак: «${idea.title}». ${idea.reason}` });
    } else if (idea.status === 'rework') {
      events.push({ type: 'judge', message: `НА ДОРАБОТКУ: «${idea.title}». не хватает: ${idea.missing}` });
    } else if (idea.status === 'ready') {
      events.push({ type: 'judge', message: `Готовые: «${idea.title}». разложил мозг.` });
    } else if (idea.status === 'puzzle') {
      events.push({ type: 'judge', message: `Пазлы: «${idea.title}». улучшает: ${improvesText(idea)}` });
    } else if (idea.status === 'later') {
      events.push({ type: 'judge', message: `Отложено: «${idea.title}». разложил мозг.` });
    }
  }
  for (const row of editor) {
    if (!row || !row.title) continue;
    events.push({
      type: 'editor',
      message: `Редактор «${clipText(row.title, 80)}»: было «${clipText(row.before, 140)}», стало «${clipText(row.after, 140)}».`,
    });
  }
  for (const line of warnings.filter((item) => item.startsWith('Повтор'))) {
    events.push({ type: 'novelty', message: line });
  }
  for (const idea of created) {
    if (idea.status === 'queue') events.push({ type: 'queue', message: `В очередь: «${idea.title}».` });
  }
  const queued = created.filter((idea) => idea.status === 'queue').length;
  events.push({ type: 'done', message: `Цикл закончен. В очередь: ${queued}.` });
  return events;
}

const OWNER_FOLDERS = new Set(['ready', 'puzzle', 'later']);
const TEXT_FIELDS = {
  title: 140,
  essence: 800,
  task: 200,
  analysis: 800,
  pros: 400,
  cons: 400,
  projects: 400,
  firstStep: 400,
};

function findOpenIdea(state, id) {
  return (state.ideas || []).find((idea) => idea.id === id && idea.status !== 'archive') || null;
}

function editableLinks(raw) {
  if (!Array.isArray(raw)) throw new HttpError(400, 'links должен быть массивом.');
  const out = [];
  for (const link of raw) {
    if (!link || typeof link !== 'object') continue;
    const url = typeof link.url === 'string' ? link.url.trim() : '';
    if (!url) continue;
    if (!isPublicHttp(url)) throw new HttpError(400, 'Ссылка должна быть публичным http(s).');
    out.push({ title: clipText(link.title || url, 160), url });
    if (out.length >= 6) break;
  }
  return out;
}

function preview(value) {
  if (value == null || value === '') return 'пусто';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return clipText(text, 80);
}

async function moveToSlag({ store, id, reason, emit }) {
  const text = clipText(reason, 2000);
  if (!text) throw new HttpError(400, 'Нужна причина шлака.');
  let idea = null;
  let locked = false;
  await store.update((draft) => {
    idea = findOpenIdea(draft, id);
    if (!idea) return;
    if (ownerLocked(idea) || OWNER_FOLDERS.has(idea.status)) {
      locked = true;
      return;
    }
    idea.status = 'slag';
    idea.reason = text;
    idea.decidedBy = 'brain';
    idea.updatedAt = new Date().toISOString();
  });
  if (!idea) throw new HttpError(404, 'Идея не найдена.');
  if (locked) {
    throw new HttpError(409, 'Решение хозяина не меняется через шлак.');
  }
  await emit({ type: 'judge', message: `Мозг перенёс в шлак: «${idea.title}». ${text}` });
  return { ok: true, id: idea.id, status: 'slag', decision: idea.decision || '' };
}

async function patchPitch({ store, id, body, emit }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Нужен JSON-объект правки.');
  }
  const keys = Object.keys(TEXT_FIELDS).concat(['links', 'scores', 'comment']);
  if (!keys.some((key) => body[key] !== undefined)) {
    throw new HttpError(400, 'Нет полей для правки.');
  }
  const next = {};
  for (const [field, limit] of Object.entries(TEXT_FIELDS)) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'string') throw new HttpError(400, `Поле ${field} должно быть строкой.`);
    next[field] = clipText(body[field], limit);
  }
  if (next.title === '') throw new HttpError(400, 'Название не может быть пустым.');
  if (body.links !== undefined) next.links = editableLinks(body.links);
  if (body.scores !== undefined) next.scores = scoresOf(body.scores);
  if (typeof body.comment === 'string') next.comment = clipText(body.comment, 1000);
  const by = body.by === 'brain' ? 'brain' : 'owner';

  let idea = null;
  const changes = [];
  await store.update((draft) => {
    idea = findOpenIdea(draft, id);
    if (!idea) return;
    for (const [field, value] of Object.entries(next)) {
      const before = idea[field];
      const same = JSON.stringify(before ?? '') === JSON.stringify(value ?? '');
      if (same) continue;
      changes.push({ field, before, after: value });
      idea[field] = value;
    }
    if (changes.length) {
      const at = new Date().toISOString();
      idea.updatedAt = at;
      idea.ownerEdits = Array.isArray(idea.ownerEdits) ? idea.ownerEdits : [];
      for (const change of changes) {
        if (change.field === 'comment' && change.after) {
          idea.comments = Array.isArray(idea.comments) ? idea.comments : [];
          idea.comments.push({ at, text: change.after, by });
          if (idea.comments.length > 30) idea.comments.splice(0, idea.comments.length - 30);
        }
        idea.ownerEdits.push({
          at,
          field: change.field,
          before: preview(change.before),
          after: preview(change.after),
          by,
        });
      }
      if (idea.ownerEdits.length > 40) idea.ownerEdits.splice(0, idea.ownerEdits.length - 40);
    }
  });
  if (!idea) throw new HttpError(404, 'Идея не найдена.');
  if (changes.length) {
    const parts = changes.map((change) => `${change.field} «${preview(change.before)}» → «${preview(change.after)}»`);
    await emit({
      type: 'editor',
      message: `Правка «${changes.some((item) => item.field === 'title') ? preview(changes.find((item) => item.field === 'title').before) : idea.title}»: ${parts.join('; ')}.`,
    });
  }
  return {
    ok: true,
    id: idea.id,
    changed: changes.map((change) => change.field),
    decision: idea.decision || '',
  };
}

module.exports = {
  DECISION_LABEL,
  MOVE_LABEL,
  HttpError,
  buildPackage,
  pendingOwnerSeeds,
  applyResult,
  rememberCorrection,
  rememberClear,
  moveToSlag,
  patchPitch,
};
