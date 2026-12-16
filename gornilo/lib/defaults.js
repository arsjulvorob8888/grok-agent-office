// Стартовые входы и лестница. Входы не сужаются лестницей.

const INPUTS = [
  {
    id: 'science',
    title: 'Наука',
    enabled: true,
    caption: 'Статьи и научные ленты. Нейросеть берёт отсюда сырьё для идей и не подгоняет его под лестницу.',
    sources: [
      { id: 'arxiv-ai', title: 'arXiv cs.AI', url: 'https://export.arxiv.org/rss/cs.AI' },
      { id: 'arxiv-qfin', title: 'arXiv q-fin', url: 'https://export.arxiv.org/rss/q-fin' },
      { id: 'arxiv-qbio', title: 'arXiv q-bio.NC', url: 'https://export.arxiv.org/rss/q-bio.NC' },
      { id: 'habr', title: 'Хабр', url: 'https://habr.com/ru/rss/articles/' },
      { id: 'sciencedaily', title: 'ScienceDaily', url: 'https://www.sciencedaily.com/rss/all.xml' },
      { id: 'nature', title: 'Nature', url: 'https://www.nature.com/nature.rss' },
    ],
  },
  {
    id: 'market',
    title: 'Рынок',
    enabled: true,
    caption: 'Новости российского рынка и публичные данные Мосбиржи. Это сырьё, не фильтр задач.',
    sources: [
      { id: 'rbc', title: 'РБК', url: 'https://rssexport.rbc.ru/rbcnews/news/30/full.rss' },
      { id: 'interfax', title: 'Интерфакс', url: 'https://www.interfax.ru/rss.asp' },
      { id: 'smartlab', title: 'Смарт-Лаб', url: 'https://smart-lab.ru/rss/' },
      { id: 'moex', title: 'MOEX ISS', url: 'https://iss.moex.com/iss/engines/stock/markets/shares/boards/TQBR/securities.json?iss.meta=off&iss.only=securities&securities.columns=SECID,SHORTNAME' },
    ],
  },
  {
    id: 'literature',
    title: 'Литература',
    enabled: true,
    caption: 'Книги и короткие выписки. Нейросеть опирается только на эти заметки и не выдумывает цитаты.',
    sources: [
      { id: 'taleb', title: 'Талеб. Антихрупкость', note: 'Небольшой ущерб может закалять систему, если есть запас и быстрый откат.' },
      { id: 'munger', title: 'Мангер. Решётка моделей', note: 'Решение проверяют несколькими независимыми моделями, а не одной красивой историей.' },
    ],
  },
  {
    id: 'networks',
    title: 'Нейросети',
    enabled: true,
    caption: 'Свободный поиск, включая абсурдные идеи. Лестница этот вход не сужает.',
    sources: [],
  },
  {
    id: 'ownerIdeas',
    title: 'Идеи Арсения',
    enabled: true,
    caption: 'Идеи, которые Арсений прислал сам. Они идут в синтез как семена для развития и никогда не вытесняются из хранилища.',
    sources: [],
  },
  {
    id: 'notes',
    title: 'Заметки',
    enabled: true,
    caption: 'Заметки хозяина из формы на странице и из POST /api/notes.',
    sources: [],
  },
];

const LADDER = [
  { id: 'devops', title: 'DevOps-карьера и удалёнка', kind: 'topic', priority: 2 },
  { id: 'trading', title: 'Трейдинг/Мосбиржа', kind: 'topic', priority: 2 },
  { id: 'poker', title: 'Покер', kind: 'topic', priority: 2 },
  { id: 'army', title: 'Военная служба', kind: 'topic', priority: 2 },
  { id: 'business', title: 'Свой бизнес', kind: 'topic', priority: 2 },
  { id: 'project', title: 'Новый проект', kind: 'topic', priority: 2 },
];

const FOCUS_MODES = ['all', 'several', 'one', 'topic', 'task', 'mini'];
const DIVERSITY = ['close', 'mixed', 'incompatible'];
const KINDS = ['topic', 'task', 'mini', 'project', 'problem', 'question'];
const INPUT_IDS = INPUTS.map((item) => item.id);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultSettings() {
  return {
    inputs: clone(INPUTS),
    ladder: clone(LADDER),
    focus: { mode: 'all', ids: [] },
    ask: { level: 1, theme: '', task: '', question: '' },
    diversity: 'mixed',
    enabled: false,
    pauseMinutes: 0,
  };
}

function defaultState() {
  return {
    version: 1,
    settings: defaultSettings(),
    ideas: [],
    notes: [],
    events: [],
    corrections: [],
    ownerSeeds: [],
    meta: {
      ticks: 0,
      lastAt: null,
      lastError: null,
      running: false,
      inputCursor: 0,
      requestedAt: null,
      thinking: false,
      lastWebhookAt: null,
      lastBrainAt: null,
      nextCycleAt: null,
      cycleStartedAt: null,
      cycleOpen: false,
      cycleErrors: 0,
      autoStop: null,
      cycleDay: null,
      cycleCount: 0,
    },
  };
}

function clipText(value, limit) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, limit);
}

function httpUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch (_) {
    return '';
  }
}

function sanitizeSource(input, kind) {
  if (!input || typeof input !== 'object') return null;
  const title = clipText(input.title, 160);
  if (!title) return null;
  if (kind === 'literature') {
    const note = clipText(input.note, 800);
    if (!note) return null;
    return { id: clipText(input.id, 40) || newId(), title, note };
  }
  const url = httpUrl(input.url);
  if (!url) return null;
  return { id: clipText(input.id, 40) || newId(), title, url };
}

function sanitizeLadderItem(input) {
  if (!input || typeof input !== 'object') return null;
  const title = clipText(input.title, 200);
  if (!title) return null;
  const kind = KINDS.includes(input.kind) ? input.kind : 'topic';
  const priority = Number(input.priority);
  return {
    id: clipText(input.id, 40) || newId(),
    title,
    kind,
    priority: priority === 1 || priority === 3 ? priority : 2,
  };
}

function sanitizeAsk(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const level = Number(raw.level);
  return {
    level: Number.isInteger(level) && level >= 1 && level <= 6 ? level : 1,
    theme: clipText(raw.theme, 400),
    task: clipText(raw.task, 400),
    question: clipText(raw.question, 400),
    direction: clipText(raw.direction, 200),
    picks: Array.isArray(raw.picks) ? raw.picks.map((item) => clipText(item, 200)).filter(Boolean).slice(0, 12) : [],
  };
}

function sanitizeSettings(input, base) {
  const settings = clone(base || defaultSettings());
  const incoming = input && typeof input === 'object' ? input : {};
  if (Array.isArray(incoming.inputs)) {
    for (const row of incoming.inputs) {
      if (!row || !INPUT_IDS.includes(row.id)) continue;
      const known = settings.inputs.find((item) => item.id === row.id);
      if (typeof row.enabled === 'boolean') known.enabled = row.enabled;
      if (typeof row.caption === 'string') known.caption = clipText(row.caption, 400);
      if (row.id === 'networks' || row.id === 'notes' || row.id === 'ownerIdeas') {
        known.sources = [];
        continue;
      }
      if (Array.isArray(row.sources)) {
        const kind = row.id === 'literature' ? 'literature' : 'feed';
        known.sources = row.sources.slice(0, 30).map((source) => sanitizeSource(source, kind)).filter(Boolean);
      }
    }
  }
  if (Array.isArray(incoming.ladder)) {
    const ladder = incoming.ladder.slice(0, 40).map(sanitizeLadderItem).filter(Boolean);
    const seen = new Set();
    settings.ladder = ladder.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }
  const focus = incoming.focus && typeof incoming.focus === 'object' ? incoming.focus : {};
  if (FOCUS_MODES.includes(focus.mode)) settings.focus.mode = focus.mode;
  const ids = Array.isArray(focus.ids) ? focus.ids.map((id) => clipText(id, 40)).filter(Boolean) : settings.focus.ids;
  const knownIds = new Set(settings.ladder.map((item) => item.id));
  settings.focus.ids = ids.filter((id) => knownIds.has(id)).slice(0, 20);
  if (settings.focus.mode === 'one') settings.focus.ids = settings.focus.ids.slice(0, 1);
  if (DIVERSITY.includes(incoming.diversity)) settings.diversity = incoming.diversity;
  settings.ask = sanitizeAsk(incoming.ask || settings.ask);
  if (typeof incoming.enabled === 'boolean') settings.enabled = incoming.enabled;
  else settings.enabled = settings.enabled === true;
  if (incoming.pauseMinutes !== undefined && incoming.pauseMinutes !== null && incoming.pauseMinutes !== '') {
    const minutes = Number(incoming.pauseMinutes);
    settings.pauseMinutes = Number.isFinite(minutes) ? Math.max(0, Math.min(180, Math.round(minutes))) : 0;
  } else {
    const current = Number(settings.pauseMinutes);
    settings.pauseMinutes = Number.isFinite(current) ? Math.max(0, Math.min(180, Math.round(current))) : 0;
  }
  return settings;
}

// Потолок хранилища идей. Когда места не хватает, сначала удаляются самые старые идеи
// из архива, потом самые старые из папки ШЛАК; только если их нет, удаляются самые
// старые идеи, как раньше. Идеи самого Арсения (fromOwner) не вытесняются никогда.
const IDEAS_MAX = 1000;

function trimIdeas(ideas, max = IDEAS_MAX) {
  const list = Array.isArray(ideas) ? ideas : [];
  let extra = list.length - max;
  if (extra <= 0) return list;
  const drop = new Set();
  const isOwner = (idea) => Boolean(idea && idea.fromOwner === true);
  const oldestFirst = (status) => list
    .map((idea, i) => ({ idea, i }))
    .filter((row) => row.idea && row.idea.status === status && !isOwner(row.idea))
    .sort((a, b) => {
      const ta = Date.parse(a.idea.createdAt || '') || 0;
      const tb = Date.parse(b.idea.createdAt || '') || 0;
      return ta !== tb ? ta - tb : a.i - b.i;
    });
  for (const status of ['archive', 'slag']) {
    for (const row of oldestFirst(status)) {
      if (extra <= 0) break;
      drop.add(row.i);
      extra -= 1;
    }
  }
  for (let i = 0; i < list.length && extra > 0; i += 1) {
    if (drop.has(i) || isOwner(list[i])) continue;
    drop.add(i);
    extra -= 1;
  }
  return list.filter((_, i) => !drop.has(i));
}

function normalizeState(input) {
  const state = defaultState();
  if (!input || typeof input !== 'object') return state;
  state.settings = sanitizeSettings(input.settings, state.settings);
  state.ideas = Array.isArray(input.ideas) ? trimIdeas(input.ideas) : [];
  state.notes = Array.isArray(input.notes) ? input.notes.slice(-100) : [];
  state.events = Array.isArray(input.events) ? input.events.slice(-200) : [];
  state.corrections = (Array.isArray(input.corrections) ? input.corrections : []).slice(-50).map((row) => {
    if (!row || typeof row !== 'object') return null;
    const pitchId = clipText(row.pitchId, 80);
    const from = clipText(row.from, 40);
    const to = clipText(row.to, 40);
    if (!pitchId || !from || !to) return null;
    return {
      pitchId,
      title: clipText(row.title, 140),
      from,
      to,
      comment: clipText(row.comment, 200),
      at: typeof row.at === 'string' ? row.at : '',
    };
  }).filter(Boolean);
  state.ownerSeeds = (Array.isArray(input.ownerSeeds) ? input.ownerSeeds : []).slice(-50).map((row) => {
    if (!row || typeof row !== 'object' || !row.id) return null;
    return {
      id: clipText(row.id, 80),
      text: clipText(row.text, 4000),
      at: typeof row.at === 'string' ? row.at : '',
      from: 'owner',
      consumedAt: typeof row.consumedAt === 'string' ? row.consumedAt : null,
    };
  }).filter(Boolean);
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {};
  state.meta.ticks = Number.isFinite(meta.ticks) ? meta.ticks : 0;
  state.meta.lastAt = typeof meta.lastAt === 'string' ? meta.lastAt : null;
  state.meta.lastError = typeof meta.lastError === 'string' ? meta.lastError : null;
  state.meta.inputCursor = Number.isFinite(meta.inputCursor) ? meta.inputCursor : 0;
  state.meta.requestedAt = typeof meta.requestedAt === 'string' ? meta.requestedAt : null;
  state.meta.thinking = meta.thinking === true;
  state.meta.lastWebhookAt = typeof meta.lastWebhookAt === 'string' ? meta.lastWebhookAt : null;
  state.meta.lastBrainAt = typeof meta.lastBrainAt === 'string' ? meta.lastBrainAt : null;
  state.meta.nextCycleAt = typeof meta.nextCycleAt === 'string' ? meta.nextCycleAt : null;
  state.meta.cycleStartedAt = typeof meta.cycleStartedAt === 'string' ? meta.cycleStartedAt : null;
  state.meta.cycleOpen = meta.cycleOpen === true;
  state.meta.cycleErrors = Number.isFinite(meta.cycleErrors) ? meta.cycleErrors : 0;
  state.meta.autoStop = typeof meta.autoStop === 'string' ? meta.autoStop : null;
  state.meta.cycleDay = typeof meta.cycleDay === 'string' ? meta.cycleDay : null;
  state.meta.cycleCount = Number.isFinite(meta.cycleCount) ? meta.cycleCount : 0;
  state.meta.running = false;
  if (meta.brain && typeof meta.brain.cycleId === 'string' && Array.isArray(meta.brain.urls)) {
    state.meta.brain = {
      cycleId: meta.brain.cycleId,
      at: typeof meta.brain.at === 'string' ? meta.brain.at : null,
      urls: meta.brain.urls.filter((url) => typeof url === 'string').slice(0, 200),
    };
  }
  return state;
}

function newId() {
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function focusedLadder(settings) {
  const ladder = settings.ladder || [];
  const mode = settings.focus && settings.focus.mode;
  const ids = new Set((settings.focus && settings.focus.ids) || []);
  if (mode === 'several') return ladder.filter((item) => ids.has(item.id));
  if (mode === 'one') return ladder.filter((item) => ids.has(item.id)).slice(0, 1);
  if (mode === 'topic') return ladder.filter((item) => item.kind === 'topic');
  if (mode === 'task') return ladder.filter((item) => item.kind === 'task');
  if (mode === 'mini') return ladder.filter((item) => item.kind === 'mini');
  return ladder.slice();
}

module.exports = {
  INPUTS,
  LADDER,
  FOCUS_MODES,
  DIVERSITY,
  defaultSettings,
  defaultState,
  sanitizeSettings,
  normalizeState,
  trimIdeas,
  IDEAS_MAX,
  focusedLadder,
  newId,
  clipText,
  clone,
};
