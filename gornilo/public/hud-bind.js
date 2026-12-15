// Живые данные HUD. Демо-генератор рисует только пыль без текста и не трогает цифры.
(function () {
  const live = window.GorniloLive && window.GorniloLive.createClient();
  if (!live) return;
  document.body.classList.add('gornilo-live', 'gornilo-ux');
  const MAP_SRC = { 0: 'notes', 1: 'science', 2: 'networks', 3: 'market' };
  const MAP_DEC = { work: 'ready', 1: 'ready', 2: 'puzzle', 3: 'later', x: 'archive' };
  const LANE = { notes: 0, science: 1, networks: 2, market: 3, literature: 4 };
  const COLOR = {
    notes: '#19E6D2',
    science: '#2D7BFF',
    networks: '#B07CFF',
    market: '#F2B84B',
    literature: '#E0A45A',
  };
  const NEUTRAL = '#8AA0BF';
  const SRC_NAME = {
    notes: 'Заметки',
    science: 'Наука',
    networks: 'Нейросети',
    market: 'Рынок',
    literature: 'Литература',
  };
  const FOLD_NAME = ['ЖДУТ ТВОЕГО РЕШЕНИЯ', 'ГОТОВЫЕ', 'ПАЗЛЫ', 'ОТЛОЖЕНО'];
  const FOLDER_HINT = {
    queue: 'идеи, по которым мозгу нужен твой ответ',
    ready: 'Сильная законченная идея, самостоятельный проект.',
    puzzle: 'Сильная идея, которая реально улучшает готовые проекты/идеи (технология, функция), сама по себе не реализуется.',
    later: 'Хорошие, но сейчас не до них, выбросить жалко.',
    rework: 'Сильные идеи, которым нужны улучшения или новые идеи',
    slag: 'Не подходит ни под один критерий, бесполезная.',
  };
  let state = null;
  let launching = false;
  let toastTimer = null;
  let diversityReady = false;
  let selectedId = '';
  let online = false;
  let replaying = false;
  let quietTimer = null;
  let replayTimer = null;
  let replayIndex = 0;
  let script = [];
  const seenEvents = new Set();

  function esc(value) {
    return String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }
  function $(id) { return document.getElementById(id); }
  function list(value) { return Array.isArray(value) ? value : []; }
  function folders() { return (state && state.folders) || {}; }

  function showToast(text, kind) {
    let toast = $('live-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'live-toast';
      toast.style.cssText = 'position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:11000;width:min(680px,calc(100% - 32px));background:#102226;color:#e7fff9;border:1px solid #3ee6d8;border-radius:4px;padding:16px 44px 16px 16px;cursor:pointer;box-shadow:0 12px 40px rgba(0,0,0,.45)';
      toast.innerHTML = '<button type="button" data-live-x aria-label="Закрыть" style="position:absolute;top:8px;right:8px;background:transparent;color:#ffb547;border:1px solid rgba(255,181,71,.5);width:32px;height:32px">✕</button><p id="live-toast-text" style="margin:0"></p>';
      document.body.appendChild(toast);
      toast.addEventListener('click', (event) => {
        if (event.target.closest && event.target.closest('[data-undo]')) return;
        toast.hidden = true;
      });
    }
    toast.style.borderColor = kind === 'bad' ? '#ff6b5e' : kind === 'warn' ? '#ffb547' : '#3ee6d8';
    $('live-toast-text').textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 8000);
    return toast;
  }

  function showUndo(text, action, ms) {
    const toast = showToast(text, 'ok');
    const line = $('live-toast-text');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.undo = '1';
    button.textContent = 'Отменить';
    button.style.cssText = 'margin-left:8px;background:transparent;color:#ffd98a;border:1px solid #ffd98a';
    line.appendChild(document.createTextNode(' '));
    line.appendChild(button);
    button.onclick = (event) => {
      event.stopPropagation();
      toast.hidden = true;
      action().catch((error) => showToast(`Ошибка. ${error.message}`, 'bad'));
    };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, ms || 30000);
  }

  function mskStamp(iso) {
    const date = iso ? new Date(iso) : new Date();
    const wall = new Date(date.getTime() + 3 * 3600 * 1000);
    const day = wall.toISOString().slice(0, 10);
    const clock = `${String(wall.getUTCHours()).padStart(2, '0')}:${String(wall.getUTCMinutes()).padStart(2, '0')}`;
    return { day, clock };
  }

  function sourceOf(idea) {
    const id = idea && Array.isArray(idea.inputs) && idea.inputs.find((item) => COLOR[item]);
    return id || '';
  }

  function paintLink() {
    const pill = $('netpill');
    if (!pill) return;
    pill.removeAttribute('href');
    pill.className = `netpill ${online ? 'ok' : 'bad'}`;
    pill.title = online ? 'Связь с сервером Горнила' : 'Нет связи с сервером';
    const span = pill.querySelector('span');
    if (span) span.textContent = online ? 'онлайн' : 'нет связи с сервером';
  }

  function questionsWord(count) {
    const n10 = count % 10;
    const n100 = count % 100;
    if (n10 === 1 && n100 !== 11) return 'вопрос';
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return 'вопроса';
    return 'вопросов';
  }

  function paintQuestions() {
    const count = list(state && state.queue).length;
    const tag = document.querySelector('.tag.a');
    if (tag) tag.textContent = `${count} ${questionsWord(count).toUpperCase()} К ВАМ`;
    const cta = document.querySelector('a.cta');
    if (cta) {
      cta.textContent = count ? 'Ответить на вопросы →' : 'Очередь пуста';
      cta.href = '#gx-q';
    }
  }

  function dayCounts() {
    const pool = ['ready', 'puzzle', 'later', 'rework'].flatMap((key) => list(folders()[key]));
    const byDay = {};
    pool.forEach((idea) => {
      const stamp = mskStamp(idea.updatedAt || idea.createdAt);
      if (!stamp.day) return;
      byDay[stamp.day] = (byDay[stamp.day] || 0) + 1;
    });
    const today = mskStamp(new Date().toISOString()).day;
    const values = Object.values(byDay);
    return {
      today: byDay[today] || 0,
      record: values.length ? Math.max(...values) : 0,
    };
  }

  function paintCounters() {
    const queue = list(state && state.queue);
    const days = dayCounts();
    const wait = $('bg-wait');
    const day = $('bg-day');
    const rec = $('bg-rec');
    if (wait) wait.textContent = String(queue.length);
    if (day) day.textContent = String(days.today);
    if (rec) rec.textContent = String(days.record);
    const cmp = $('cmp-day');
    if (cmp) cmp.textContent = '';
    const label = wait && wait.nextElementSibling;
    if (label) {
      const next = queue[0] ? queue[0].title : 'пусто';
      label.innerHTML = `ждут решения<span class="wnx">следующая на решение (${queue.length}) · ${esc(next)}</span>`;
    }
  }

  function foldHtml(name, ideas, hint, withTitles) {
    const titles = withTitles
      ? ideas.slice(0, 3).map((idea) => `<button type="button" class="ft" data-live-id="${esc(idea.id)}">${esc(idea.title)}</button>`).join('')
      : '';
    return `<div class="fh"><span class="fn" title="${esc(hint)}">${name} ›</span><span class="fk">${ideas.length}</span></div>${titles ? `<div class="ftitles">${titles}</div>` : ''}`;
  }

  function paintFolds() {
    const nodes = document.querySelectorAll('#gx-ov .gx-fold');
    const groups = [
      list(state && state.queue),
      list(folders().ready),
      list(folders().puzzle),
      list(folders().later),
    ];
    nodes.forEach((node, index) => {
      if (!FOLD_NAME[index]) return;
      const ideas = groups[index] || [];
      const key = ['queue', 'ready', 'puzzle', 'later'][index];
      node.innerHTML = `<span class="fn" title="${esc(FOLDER_HINT[key])}">${['Ждут', 'Готовые', 'Пазлы', 'Отложено'][index]}</span><span class="fk">${ideas.length}</span>`;
      node.removeAttribute('title');
      node.dataset.count = String(ideas.length);
      node.dataset.liveFolder = ['queue', 'ready', 'puzzle', 'later'][index];
    });
    const slag = list(folders().slag);
    const rework = list(folders().rework);
    const slagNode = document.querySelector('#gx-ov .gx-bin.slag');
    const storeNode = document.querySelector('#gx-ov .gx-bin:not(.slag)');
    if (slagNode) {
      slagNode.title = FOLDER_HINT.slag;
      slagNode.dataset.liveFolder = 'slag';
      slagNode.innerHTML = `<span class="fn" title="${esc(FOLDER_HINT.slag)}">Шлак</span><span class="fk">${slag.length}</span>`;
    }
    if (storeNode) {
      storeNode.title = FOLDER_HINT.rework;
      storeNode.dataset.liveFolder = 'rework';
      storeNode.innerHTML = `<span class="fn" title="${esc(FOLDER_HINT.rework)}">Доработка</span><span class="fk">${rework.length}</span>`;
    }
  }

  function paintQueue() {
    const queue = list(state && state.queue);
    const node = $('gx-q');
    if (!node) return;
    const decided = state && state.progress ? state.progress.decided : 0;
    const total = decided + queue.length;
    const width = total ? Math.round(decided / total * 100) : 0;
    node.innerHTML = `<h5><span>ОЧЕРЕДЬ</span><span class="qit">итог дня: в папки <b>${dayCounts().today}</b></span><button type="button" class="qnx" id="q-nx">Следующая на решение (${queue.length})</button><button type="button" class="qall" id="q-all">Вся очередь</button></h5><div class="qbar qbig2"><i style="width:${width}%"></i><span>решено <b>${decided}</b>/${total}</span></div><ol>${queue.map((idea, index) => `<li data-live-id="${esc(idea.id)}"${idea.id === selectedId ? ' class="cur"' : ''}><em>${index + 1}</em><span>${esc(idea.title)}</span></li>`).join('') || '<li class="emp">очередь пуста</li>'}</ol>`;
  }

  function paintJournal() {
    const node = $('log');
    if (!node || !state) return;
    const rows = list(state.events).slice(-8).reverse();
    node.innerHTML = rows.length
      ? rows.map((event) => `<div><span class="lt">${esc(mskStamp(event.at).clock)}</span><span class="lx">${esc(event.message)}</span></div>`).join('')
      : '<div><span class="lx">журнал пуст</span></div>';
    const last = $('g-last');
    const fresh = rows[0];
    if (last) {
      last.textContent = fresh
        ? `${mskStamp(fresh.at).clock} ${fresh.message}`
        : 'журнал пуст';
    }
  }

  function allIdeas() {
    const bag = list(state && state.queue).concat(
      ['ready', 'puzzle', 'later', 'rework', 'slag'].flatMap((key) => list(folders()[key])),
      list(state && state.archive),
    );
    const map = new Map();
    bag.forEach((idea) => { if (idea && idea.id && !map.has(idea.id)) map.set(idea.id, idea); });
    return [...map.values()];
  }

  function ideaByTitle(title) {
    return allIdeas().find((idea) => idea.title === title) || null;
  }

  function linkItems(links) {
    return list(links).map((link) => {
      if (!link) return null;
      if (typeof link === 'string') return { title: link, url: '' };
      return { title: link.title || link.url || '', url: link.url || '' };
    }).filter((link) => link && (link.title || link.url));
  }

  function pitchSection(title, value, empty) {
    const text = String(value || '').trim();
    const body = text ? `<p>${esc(text)}</p>` : `<p>${empty || ''}</p>`;
    return `<details class="pz-s pz-d" open><summary>${title}</summary>${body}</details>`;
  }

  function improvesLine(idea) {
    return list(idea && idea.improves).map((item) => (item && (item.text || item.id)) || '').filter(Boolean).join('; ');
  }

  function renderPitch(idea, mode) {
    const links = linkItems(idea && idea.links);
    const linkHtml = links.length
      ? `<ul class="pz-ln">${links.map((link) => (link.url
        ? `<li><a href="${esc(link.url)}" target="_blank" rel="noopener">${esc(link.title || link.url)}</a></li>`
        : `<li>${esc(link.title)}</li>`)).join('')}</ul>`
      : '';
    const reading = mode === 'read';
    const blocks = [
      ['СУТЬ', idea && idea.essence, ''],
      ['ЗАДАЧА', idea && idea.task, ''],
      ['АНАЛИЗ', idea && idea.analysis, ''],
      ['ПЛЮСЫ', idea && idea.pros, ''],
      ['МИНУСЫ', idea && idea.cons, ''],
      ['ПРОЕКТЫ', idea && idea.projects, reading ? '' : 'проект не указан'],
      ['ПЕРВЫЙ ШАГ', idea && idea.firstStep, ''],
      ['УЛУЧШАЕТ', improvesLine(idea), ''],
      ['НЕ ХВАТАЕТ', idea && idea.missing, ''],
    ];
    const html = blocks.filter(([, value, empty]) => !reading || String(value || '').trim() || empty).map(([title, value, empty]) => pitchSection(title, value, empty));
    if (!reading || linkHtml) html.push(`<details class="pz-s pz-d" open><summary>ССЫЛКИ</summary>${linkHtml || '<p></p>'}</details>`);
    if (!reading) html.unshift(`<div class="pz-one"><b>ПИТЧ</b>${esc(idea && idea.title ? idea.title : '')}</div>`);
    return html.join('');
  }

  function lookupIdea(particle) {
    if (particle && particle.liveId) {
      const found = allIdeas().find((item) => item.id === particle.liveId);
      if (found) return found;
    }
    if (particle && particle.txt) {
      const found = ideaByTitle(particle.txt);
      if (found) return found;
    }
    return null;
  }

  window.GorniloLivePitch = function livePitch(particle) {
    return renderPitch(lookupIdea(particle) || window.GorniloLiveIdea || null);
  };

  const STATUS_LABEL = {
    queue: 'анкета · ждёт решения',
    ready: 'готовые',
    puzzle: 'пазлы',
    later: 'отложено',
    rework: 'на доработку',
    slag: 'шлак',
  };
  const SCORE_AXIS = [
    ['новизна', 'novelty'],
    ['польза', 'usefulness'],
    ['выполнимость', 'feasibility'],
    ['связь с целями', 'fit'],
  ];

  function versionSuffix(idea) {
    const title = idea.title || '';
    const hits = list(state && state.events).filter((event) => {
      const message = event && event.message ? event.message : '';
      return message.includes(`«${title}»`) && (event.type === 'judge' || /[Пп]ередел/.test(message));
    });
    if (!hits.length && idea.status !== 'rework') return '';
    const count = Math.max(hits.length, idea.status === 'rework' ? 1 : 0);
    return count ? ` · v${count + 1}` : '';
  }

  function parentsOf(idea) {
    const title = idea && idea.title;
    if (!title) return [];
    for (const event of list(state && state.events)) {
      const message = event && event.message ? event.message : '';
      if (!message.includes(`«${title}»`)) continue;
      const match = message.match(/из:\s*([^.]*)/);
      if (!match) continue;
      return match[1].split(',').map((item) => item.trim()).filter(Boolean);
    }
    return [];
  }

  function tokens(text) {
    return String(text || '').toLowerCase().split(/[^a-zа-яё0-9]+/i).filter((word) => word.length > 3);
  }

  function nearestInFolders(idea) {
    const pool = ['ready', 'puzzle', 'later', 'rework'].flatMap((key) => list(folders()[key]))
      .filter((other) => other && other.id !== idea.id && other.title);
    if (!pool.length) return '';
    const mine = new Set(tokens(idea.title));
    let best = null;
    let score = 0;
    pool.forEach((other) => {
      const shared = tokens(other.title).filter((word) => mine.has(word)).length;
      const pct = mine.size ? Math.round(shared / mine.size * 100) : 0;
      if (pct > score) { score = pct; best = other; }
    });
    if (!best || score <= 0) return '';
    return `«${best.title}», похожесть ${score}%`;
  }

  function paintScores(idea) {
    const scores = idea && idea.scores ? idea.scores : null;
    const values = SCORE_AXIS.map(([, key]) => {
      const value = scores && scores[key];
      return value == null || value === '' ? null : Number(value);
    });
    const known = values.filter((value) => Number.isFinite(value));
    const valueNode = $('c-v');
    if (valueNode) valueNode.textContent = known.length === values.length ? (known.reduce((sum, value) => sum + value, 0) / known.length).toFixed(1) : 'нет данных';
    const axes = $('c-ax');
    if (axes) {
      axes.innerHTML = SCORE_AXIS.map(([label], index) => {
        const value = values[index];
        const text = Number.isFinite(value) ? String(value) : 'нет данных';
        const width = Number.isFinite(value) ? Math.round(value / 5 * 100) : 0;
        return `<div class="gx-ax"><span>${label}</span><span class="b"><i style="width:${width}%"></i></span><b>${text}</b></div>`;
      }).join('');
    }
    const ring = $('c-ring');
    if (ring) ring.innerHTML = '';
  }

  function paintCard() {
    const titleNode = $('c-t');
    const shown = titleNode ? titleNode.textContent.replace(/ · v\d+$/, '') : '';
    const idea = (selectedId && allIdeas().find((item) => item.id === selectedId))
      || ideaByTitle(shown)
      || list(state && state.queue)[0]
      || null;
    window.GorniloLiveIdea = idea;
    const clear = (id, html) => { const node = $(id); if (node) node.innerHTML = html; };
    const write = (id, value) => { const node = $(id); if (node) node.textContent = value; };
    if (!idea) {
      if (titleNode) titleNode.textContent = 'Очередь пуста';
      const full = $('c-fullb');
      if (full) full.innerHTML = renderPitch(null);
      ['c-ed', 'c-was', 'c-ls', 'c-sug', 'c-near', 'c-triz', 'c-lin', 'c-par', 'c-next', 'c-imp'].forEach((id) => clear(id, ''));
      write('c-src', 'нет данных');
      write('c-stg', 'нет данных');
      write('c-i1', 'нет данных');
      write('c-i2', 'нет данных');
      write('c-i3', 'нет данных');
      paintScores(null);
      const why = $('live-why');
      if (why) why.hidden = true;
      return;
    }
    const inputs = list(idea.inputs);
    const parents = parentsOf(idea);
    const nearest = nearestInFolders(idea);
    const improves = improvesLine(idea);
    const status = idea.fromOwner
      ? `от хозяина · ${idea.grainStage || 'зерно принято'}`
      : idea.decidedBy === 'brain'
      ? `разложил мозг${improves ? ` · улучшает: ${improves}` : ''}${idea.missing ? ` · не хватает: ${idea.missing}` : ''}`
      : (idea.decision || STATUS_LABEL[idea.status] || 'нет данных');
    if (titleNode) titleNode.textContent = `${idea.title}${versionSuffix(idea)}`;
    write('c-auto', '· живая идея');
    write('c-stg', status);
    write('c-src', idea.fromOwner ? 'от хозяина' : (inputs.length ? inputs.map((id) => SRC_NAME[id] || id).join(', ') : 'нет данных'));
    write('c-age', '');
    write('c-i1', parents.length ? parents.join(' → ') : (inputs.length ? inputs.map((id) => SRC_NAME[id] || id).join(', ') : 'нет данных'));
    write('c-i2', idea.analysis || 'нет данных');
    write('c-i3', status);
    clear('c-was', '');
    clear('c-ls', '');
    clear('c-ed', idea.essence ? `<div class="ced"><p class="sut">${esc(idea.essence)}</p></div>` : '<p>нет данных</p>');
    const pitch = $('c-pitch');
    if (pitch) pitch.textContent = idea.essence || 'нет данных';
    const full = $('c-fullb');
    if (full) full.innerHTML = renderPitch(idea);
    clear('c-lin', parents.length ? `<em>Родословная:</em> ${esc(parents.join(' → '))}` : '<em>Родословная:</em> нет данных');
    clear('c-near', nearest ? `<b>Ближайший в папках</b> ${esc(nearest)}` : '');
    clear('c-sug', idea.firstStep ? `<div class="nx"><b>Следующий шаг</b>${esc(idea.firstStep)}</div>` : '<div class="nx"><b>Следующий шаг</b>нет данных</div>');
    clear('c-triz', '');
    clear('c-par', '');
    const imp = $('c-imp');
    if (imp) imp.style.display = 'none';
    const head = document.querySelector('#card h4');
    if (head && head.firstChild) head.firstChild.textContent = 'КАРТОЧКА ИДЕИ · ЖИВАЯ ';
    paintScores(idea);
    const why = $('live-why');
    if (why) why.hidden = idea.decidedBy !== 'brain';
  }

  function gorniloOn() {
    return Boolean(state && state.settings && state.settings.enabled);
  }

  function applyScene() {
    const on = gorniloOn();
    window.GorniloScenePaused = !on;
    document.body.classList.toggle('gornilo-idle', !on);
    const stage = $('stage');
    let veil = $('g-idle');
    if (!on) {
      stopReplay(true);
      const replay = $('live-replay');
      if (replay) replay.hidden = true;
      const plaque = $('live-plaque');
      if (plaque) plaque.hidden = true;
      if (!veil && stage) {
        veil = document.createElement('div');
        veil.id = 'g-idle';
        veil.innerHTML = '<div class="g-breath" aria-hidden="true"></div><p>Горнило выключено · режим ожидания</p><button type="button" id="g-idle-on">Включить</button>';
        stage.appendChild(veil);
        const button = $('g-idle-on');
        if (button) button.onclick = () => {
          if (!state) return;
          const settings = structuredClone(state.settings || {});
          settings.enabled = true;
          live.saveSettings(settings).then(refresh).catch((error) => showToast(`Ошибка. ${error.message}`, 'bad'));
        };
      }
      if (veil) veil.hidden = false;
    } else if (veil) veil.hidden = true;
  }

  function paintChrome() {
    const badge = document.querySelector('.gx-title .ex');
    if (badge) badge.textContent = 'ЖИВОЙ ПОТОК';
    paintQuestions();
    paintLink();
    const replay = $('live-replay');
    if (replay) replay.hidden = true;
    applyScene();
  }

  const LADDER_KIND = { project: 'ПРОЕКТ', topic: 'ТЕМА', problem: 'ПРОБЛЕМА', question: 'ВОПРОС', task: 'ЗАДАЧА', mini: 'МИНИ' };
  const LADDER_FROM = { проект: 'project', тема: 'topic', проблема: 'problem', вопрос: 'question' };

  function ladderSignature(items) {
    return (items || []).map((item) => [item.id, item.title, item.kind, item.priority || 2].join('\u0001')).join('\n');
  }

  function dirToLadder(dir) {
    if (!dir || typeof dir !== 'object') return null;
    const title = String(dir.n || '').replace(/\s+/g, ' ').trim();
    const id = String(dir.id || '').trim();
    if (!title || !id) return null;
    const kind = LADDER_FROM[String(dir.t || '').toLowerCase()] || 'topic';
    const priority = Number(dir.pr);
    return {
      id: id.slice(0, 40),
      title: title.slice(0, 200),
      kind,
      priority: priority === 1 || priority === 3 ? priority : 2,
    };
  }

  let ladderMigrateChecked = false;

  async function migrateLocalLadder() {
    if (ladderMigrateChecked || !state || !live.getToken()) return;
    let done = '';
    try { done = localStorage.getItem('gornilo-ladder-migrated') || ''; } catch (e) { done = '1'; }
    if (done === '1') { ladderMigrateChecked = true; return; }
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem('gornilo-r10-nastroyki') || 'null'); } catch (e) { raw = null; }
    const local = raw && Array.isArray(raw.dirs) ? raw.dirs.map(dirToLadder).filter(Boolean) : [];
    if (!local.length) { ladderMigrateChecked = true; return; }
    if (ladderSignature(local) === ladderSignature(state.settings.ladder)) {
      try { localStorage.setItem('gornilo-ladder-migrated', '1'); } catch (e) { /* память закрыта */ }
      ladderMigrateChecked = true;
      return;
    }
    try {
      const settings = structuredClone(state.settings);
      settings.ladder = local;
      await live.saveSettings(settings);
      try { localStorage.setItem('gornilo-ladder-migrated', '1'); } catch (e) { /* память закрыта */ }
      ladderMigrateChecked = true;
      state = await live.state();
      showToast('Пункты ЛС с этого браузера записаны на сервер', 'ok');
    } catch (error) {
      const err = $('g-ls-err');
      if (err) err.textContent = 'не сохранено';
      showToast(`${ownerHint(error)} Список на сервере не изменён.`, 'bad');
    }
  }

  function paintLadderList() {
    const node = $('ls-list');
    if (!node || !state) return;
    if (node.querySelector('#g-ls-form')) return;
    const items = (state.settings && state.settings.ladder) || [];
    const rows = items.map((item, index) => `<div class="ls-i"><em class="t">${esc(LADDER_KIND[item.kind] || 'ТЕМА')}</em><span class="ls-n">${esc(item.title)}</span><span class="pr">P${item.priority || 2}</span><button type="button" class="ls-e" data-ls-edit="${index}" title="Изменить пункт ЛС">✎</button></div>`).join('');
    node.innerHTML = `<div class="ls-cap"><b>ЛС</b> — что решаем. Список на сервере. Входы не сужаются.</div><div class="ls-h">ПУНКТЫ ЛС <small>проекты · проблемы · вопросы · темы</small><button type="button" data-ls-add="1">＋ пункт</button></div>${rows}<p id="g-ls-err"></p>`;
  }

  function openLadderForm(index) {
    const node = $('ls-list');
    if (!node || !state) return;
    const items = (state.settings.ladder || []).slice();
    const item = index >= 0 ? items[index] : { id: '', title: '', kind: 'topic', priority: 2 };
    const options = ['project', 'topic', 'problem', 'question'].map((kind) => `<option value="${kind}" ${item.kind === kind ? 'selected' : ''}>${LADDER_KIND[kind]}</option>`).join('');
    const priorities = [1, 2, 3].map((value) => `<option value="${value}" ${Number(item.priority || 2) === value ? 'selected' : ''}>P${value}${value === 1 ? ' — больше идей' : value === 3 ? ' — меньше идей' : ''}</option>`).join('');
    const old = $('g-ls-form');
    if (old) old.remove();
    const form = document.createElement('div');
    form.id = 'g-ls-form';
    form.innerHTML = `<label>Название<input id="g-ls-title" value="${esc(item.title || '')}"></label><label>Тип<select id="g-ls-kind">${options}</select></label><label>Приоритет<select id="g-ls-pr">${priorities}</select></label><p><button type="button" id="g-ls-ok">Сохранить</button>${index >= 0 ? '<button type="button" id="g-ls-del">Удалить</button>' : ''}<button type="button" id="g-ls-no">Отмена</button></p><p id="g-ls-err"></p>`;
    node.prepend(form);
    const title = $('g-ls-title');
    if (title) title.focus();
    $('g-ls-no').onclick = () => { form.remove(); paintLadderList(); };
    $('g-ls-ok').onclick = () => {
      const nextTitle = title.value.replace(/\s+/g, ' ').trim();
      if (!nextTitle) {
        $('g-ls-err').textContent = 'не сохранено';
        return;
      }
      const next = items.slice();
      const row = {
        id: item.id || `ls_${Date.now().toString(36)}`,
        title: nextTitle,
        kind: $('g-ls-kind').value,
        priority: Number($('g-ls-pr').value),
      };
      if (index >= 0) next[index] = row;
      else next.push(row);
      saveLadder(next);
    };
    const del = $('g-ls-del');
    if (del) del.onclick = () => saveLadder(items.filter((_, at) => at !== index));
  }

  async function saveLadder(next) {
    if (!state) return;
    const err = $('g-ls-err');
    try {
      const settings = structuredClone(state.settings);
      settings.ladder = next;
      await live.saveSettings(settings);
      state = await live.state();
      const form = $('g-ls-form');
      if (form) form.remove();
      paintLadderList();
      showToast('Пункты ЛС сохранены', 'ok');
    } catch (error) {
      if (err) err.textContent = 'не сохранено';
      showToast(`${ownerHint(error)} не сохранено`, 'bad');
    }
  }

  function bindLadder() {
    if (!$('g-ls-style')) {
      const style = document.createElement('style');
      style.id = 'g-ls-style';
      style.textContent = '#ls-list #g-ls-form{margin:8px 0;padding:8px;border:1px solid #19B8AA;background:#f4fbfb;color:#10222b}#ls-list #g-ls-form label{display:block;margin-top:6px;font-weight:700}#ls-list #g-ls-form input,#ls-list #g-ls-form select{display:block;width:100%;margin-top:4px;min-height:36px}#g-ls-err{color:#c0392b;font-weight:700;min-height:1.2em;margin:6px 0}';
      document.head.appendChild(style);
    }
    const node = $('ls-list');
    if (!node || node.dataset.liveLadder) return;
    node.dataset.liveLadder = '1';
    node.addEventListener('click', (event) => {
      const button = event.target.closest && event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-ls-add')) {
        event.preventDefault();
        event.stopPropagation();
        openLadderForm(-1);
      } else if (button.hasAttribute('data-ls-edit')) {
        event.preventDefault();
        event.stopPropagation();
        openLadderForm(Number(button.getAttribute('data-ls-edit')));
      }
    });
  }

  function paint() {
    if (!state) return;
    paintCounters();
    paintFolds();
    placeFolds();
    parkLabels();
    paintQueue();
    paintJournal();
    paintCard();
    paintChrome();
    paintRun();
    paintSwitch();
    paintKpis();
    paintAsk();
    paintLadderList();
    placeSources();
    showIdeasOnce();
    if (!listReady && $('dlg')) {
      listReady = true;
      showQueue();
    }
  }

  const shownIdeas = new Set();

  function showIdeasOnce() {
    if (!window.GorniloHudApi || !window.GorniloHudApi.spawnSeed) return;
    allIdeas().slice(0, 16).forEach((idea) => {
      if (!idea || !idea.id || shownIdeas.has(idea.id)) return;
      shownIdeas.add(idea.id);
      const actor = actorFromIdea(idea);
      window.GorniloHudApi.spawnSeed({
        live: 1,
        txt: actor.title,
        src: actor.lane,
        fate: actor.fate === 'archive' ? 'queue' : actor.fate,
        reason: actor.reason,
        color: actor.color,
        srcName: actor.srcName,
        id: actor.id,
        dur: 40,
      });
    });
  }

  let askHtml = '';

  function currentAsk() {
    const ask = (state && state.settings && state.settings.ask) || {};
    const level = Number(ask.level);
    return {
      level: Number.isInteger(level) && level >= 1 && level <= 6 ? level : 1,
      theme: ask.theme || '',
      task: ask.task || '',
      question: ask.question || '',
      direction: ask.direction || '',
      picks: Array.isArray(ask.picks) ? ask.picks : [],
    };
  }

  function askSentence(ask) {
    if (ask.question) return ask.question;
    if (ask.task) return ask.task;
    if (ask.theme) return `${ask.theme}. мозг формулирует задачу…`;
    return 'все проекты, поток поровну';
  }

  function paintAsk() {
    const ask = currentAsk();
    const sentence = `Сейчас Горнило ищет ответ на вопрос: ${askSentence(ask)}`;
    const pane = $('g-pane-spark') || $('pane-f');
    if (pane && !$('g-ask')) {
      const banner = document.createElement('p');
      banner.id = 'g-ask';
      pane.insertBefore(banner, pane.firstChild);
    }
    const banner = $('g-ask');
    if (banner) banner.textContent = sentence;
    const near = $('g-ask-spark');
    if (near) near.remove();
    const lad = $('lad');
    if (!lad) return;
    const pending = ask.level >= 4 && ask.theme && !ask.task;
    const pendingQ = ask.level >= 4 && ask.theme && !ask.question;
    const steps = [
      [1, 'Все проекты', 'поток поровну'],
      [2, 'Несколько', ask.level >= 2 ? 'шире темы' : ''],
      [3, 'Направление', ask.level >= 3 ? 'внутри темы' : ''],
      [4, 'Тема', ask.theme],
      [5, 'Задача', ask.task || (pending ? 'мозг формулирует задачу…' : '')],
      [6, 'Мини-вопрос', ask.question || (pendingQ ? 'мозг формулирует задачу…' : '')],
    ];
    const html = steps.map(([level, name, text]) => {
      const cls = level === ask.level ? 'on' : '';
      return `<li class="${cls}" data-ask="${level}" data-i="${level}"><b>${esc(name)}</b>${text ? `<small>${esc(text)}</small>` : ''}</li>`;
    }).join('');
    if (lad.innerHTML !== html) {
      askHtml = html;
      lad.innerHTML = html;
    }
    paintAskDetail(ask);
  }

  function paintAskDetail(ask) {
    const lad = $('lad');
    if (!lad) return;
    let more = $('g-ask-more');
    if (!more) {
      more = document.createElement('div');
      more.id = 'g-ask-more';
      lad.insertAdjacentElement('afterend', more);
    }
    if (more.contains(document.activeElement)) return;
    const items = (state && state.settings && state.settings.ladder) || [];
    let body = '';
    if (ask.level === 2) {
      body = items.map((item) => `<label class="g-pick"><input type="checkbox" data-pick="${esc(item.title)}" ${(ask.picks || []).includes(item.title) ? 'checked' : ''}> ${esc(item.title)}</label>`).join('');
    } else if (ask.level === 3) {
      body = items.map((item) => `<label class="g-pick"><input type="radio" name="g-dir" data-dir="${esc(item.title)}" ${ask.direction === item.title ? 'checked' : ''}> ${esc(item.title)}</label>`).join('');
    } else if (ask.level === 4) {
      body = `<label>Тема<textarea id="g-ask-theme" rows="2">${esc(ask.theme || '')}</textarea></label>`;
    } else if (ask.level === 5) {
      body = `<label>Задача<textarea id="g-ask-task" rows="2">${esc(ask.task || '')}</textarea></label>`;
    } else if (ask.level === 6) {
      body = `<label>Вопрос<textarea id="g-ask-question" rows="2">${esc(ask.question || '')}</textarea></label>`;
    } else {
      body = '<p class="g-pick">Поток поровну. Входы лестница не сужает.</p>';
    }
    more.innerHTML = `${body}<p id="g-ask-err"></p>`;
    more.querySelectorAll('[data-pick]').forEach((input) => {
      input.addEventListener('change', () => {
        const picks = [...more.querySelectorAll('[data-pick]:checked')].map((node) => node.getAttribute('data-pick'));
        saveAsk({ ...currentAsk(), picks });
      });
    });
    more.querySelectorAll('[data-dir]').forEach((input) => {
      input.addEventListener('change', () => saveAsk({ ...currentAsk(), direction: input.getAttribute('data-dir') }));
    });
    const theme = $('g-ask-theme');
    const task = $('g-ask-task');
    const question = $('g-ask-question');
    if (theme) theme.addEventListener('change', () => saveAsk({ ...currentAsk(), theme: theme.value.trim() }));
    if (task) task.addEventListener('change', () => saveAsk({ ...currentAsk(), task: task.value.trim() }));
    if (question) question.addEventListener('change', () => saveAsk({ ...currentAsk(), question: question.value.trim() }));
  }

  async function saveAsk(next) {
    if (!state) return;
    const previous = currentAsk();
    state.settings.ask = next;
    paintAsk();
    const err = $('g-ask-err');
    try {
      const settings = structuredClone(state.settings);
      settings.ask = next;
      await live.saveSettings(settings);
      if (err) err.textContent = '';
      await refresh();
    } catch (error) {
      state.settings.ask = previous;
      paintAsk();
      const node = $('g-ask-err');
      if (node) node.textContent = ownerHint(error);
    }
  }

  function chooseLevel(level) {
    const ask = currentAsk();
    saveAsk({ ...ask, level });
  }

  function bindNarrow() {
    const button = $('f-own-b');
    const field = $('f-own');
    if (!button || !field || button.dataset.liveAsk) return;
    button.dataset.liveAsk = '1';
    field.title = 'Полный текст темы. Лестница сужает только вопрос, входы не трогает.';
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.ctrlKey) event.stopPropagation();
    }, true);
    field.addEventListener('input', () => { field.title = field.value || 'Полный текст темы. Лестница сужает только вопрос, входы не трогает.'; });
    const lad = $('lad');
    if (lad && !lad.dataset.askBound) {
      lad.dataset.askBound = '1';
      lad.addEventListener('click', (event) => {
        const row = event.target.closest && event.target.closest('[data-ask]');
        if (!row || event.target.closest('input, textarea, label.g-pick')) return;
        event.preventDefault();
        event.stopPropagation();
        chooseLevel(Number(row.getAttribute('data-ask')));
      });
    }
    button.onclick = async () => {
      const text = field.value.trim();
      if (!text || !state) return;
      const settings = structuredClone(state.settings);
      settings.ask = { level: 4, theme: text, task: '', question: '' };
      const banner = $('g-ask');
      if (banner) banner.textContent = `Сейчас Горнило ищет ответ на вопрос: ${text}. мозг формулирует задачу…`;
      try {
        await live.saveSettings(settings);
        await refresh();
        showToast('Сузили до темы. Мозг сформулирует задачу.', 'ok');
      } catch (error) {
        showToast(ownerHint(error), 'bad');
      }
    };
  }

  function todayKey() {
    return mskStamp(new Date().toISOString()).day;
  }

  function isToday(idea) {
    return mskStamp(idea && (idea.updatedAt || idea.createdAt)).day === todayKey();
  }

  function setKpi(id, value, label, title) {
    const node = $(id);
    if (!node) return;
    const tile = node.closest('.gx-kpi');
    node.textContent = value;
    const caption = tile && tile.querySelector('i');
    if (caption) caption.textContent = label;
    if (tile) tile.title = title;
  }

  function paintKpis() {
    if (!state) return;
    const day = todayKey();
    const events = list(state.events);
    const onDay = (event) => mskStamp(event && event.at).day === day;
    const ideas = allIdeas();
    const touched = ideas.filter(isToday);
    const slagToday = list(folders().slag).filter(isToday).length;
    setKpi('k-in', String(events.filter((event) => event.type === 'grain' && onDay(event)).length), 'зёрен сегодня', 'Сколько зёрен журнал записал сегодня по Москве.');
    setKpi('k-sy', String(events.filter((event) => event.type === 'cross' && onDay(event)).length), 'синтезов сегодня', 'Сколько скрещиваний журнал записал сегодня по Москве.');
    if (!touched.length) setKpi('k-ot', 'нет данных', 'отсеяно сегодня', 'Доля идей, ушедших в шлак сегодня. За сегодня записей ещё нет.');
    else setKpi('k-ot', `${Math.round(slagToday / touched.length * 100)}%`, 'отсеяно сегодня', `В шлак сегодня ушло ${slagToday} из ${touched.length} идей, которых коснулись сегодня.`);
    const focus = state.settings && state.settings.focus;
    const mode = focus && focus.mode;
    if (!ideas.length) setKpi('k-fc', 'нет данных', 'доля фокуса', 'Доля идей в выбранном фокусе. Идей в базе ещё нет.');
    else if (!mode || mode === 'all') setKpi('k-fc', 'все', 'фокус: все', 'Фокус лестницы не сужен: учитываются все направления.');
    else {
      const ids = new Set(list(focus.ids));
      const hit = ideas.filter((idea) => ids.has(idea.ladderId)).length;
      setKpi('k-fc', `${Math.round(hit / ideas.length * 100)}%`, 'доля фокуса', `В выбранном фокусе ${hit} из ${ideas.length} идей.`);
    }
    setKpi('k-dup', String(events.filter((event) => event.type === 'novelty' && onDay(event)).length), 'дубли сегодня', 'Сколько близких повторов журнал отклонил сегодня.');
    const rework = list(folders().rework);
    if (!rework.length) setKpi('k-lp', 'нет данных', 'петля', 'Сравнение новой версии с исходной. Таких пар в базе ещё нет.');
    else setKpi('k-lp', String(rework.length), 'на доработке', `Сейчас на доработке ${rework.length}. Пары «стало сильнее исходного» база отдельно не хранит, поэтому здесь число, не процент.`);
    const returned = list(state.corrections).filter((row) => row.from === 'slag').length;
    const button = $('k-au');
    if (button) {
      const value = button.querySelector('b');
      if (value) value.textContent = String(returned);
      const caption = button.querySelector('i');
      if (caption) caption.textContent = 'из шлака';
      button.title = `Вернули из шлака: ${returned}. Сейчас в шлаке: ${list(folders().slag).length}.`;
    }
  }

  function paintRun() {
    const run = $('live-run');
    const cycle = (state && state.cycle) || {};
    if (run && launching) {
      run.disabled = true;
      run.textContent = 'Запускаю…';
    } else if (run) {
      run.disabled = Boolean(cycle.running);
      run.textContent = 'Запустить цикл';
    }
    const status = $('live-status');
    if (!status || !state) return;
    const llm = state.llm || {};
    if (!llm.configured && cycle.thinking) status.textContent = 'мозг думает…';
    else if (!llm.configured && cycle.requestedAt) status.textContent = `заявка ждёт · ближайший ${cycle.nextRunLabel || ''}`;
    else status.textContent = online ? 'онлайн' : 'нет связи с сервером';
  }

  function workForm(idea) {
    if (!idea) return '<div id="g-work" hidden><p>Нет идеи.</p></div>';
    const fields = [
      ['title', 'Название'],
      ['essence', 'Суть'],
      ['task', 'Задача'],
      ['analysis', 'Анализ'],
      ['pros', 'Плюсы'],
      ['cons', 'Минусы'],
      ['projects', 'Проекты'],
      ['firstStep', 'Первый шаг'],
    ].map(([key, label]) => `<label>${label}<textarea data-field="${key}">${esc(idea[key] || '')}</textarea></label>`).join('');
    const links = list(idea.links).map((link) => link.url).join('\n');
    return `<div id="g-work" hidden>${fields}<label>Ссылки, по одной в строке<textarea data-field="links">${esc(links)}</textarea></label></div>`;
  }

  function formBody(root) {
    const body = {};
    root.querySelectorAll('[data-field]').forEach((node) => {
      const key = node.getAttribute('data-field');
      if (key === 'links') {
        body.links = node.value.split('\n').map((line) => line.trim()).filter(Boolean).map((url) => ({ title: url, url }));
      } else body[key] = node.value;
    });
    return body;
  }

  const MOVE_NAME = {
    queue: 'Ждут решения',
    ready: 'ГОТОВЫЕ',
    puzzle: 'ПАЗЛЫ',
    later: 'ОТЛОЖЕНО',
    rework: 'НА ДОРАБОТКУ',
    slag: 'ШЛАК',
  };

  function workMessage(root, text, bad) {
    const node = root && root.querySelector('#g-work-msg');
    if (!node) return;
    node.textContent = text;
    node.style.color = bad ? '#ff6b5e' : '#138a4c';
  }

  function ownerHint(error) {
    if (error && (error.status === 401 || error.status === 503)) return 'Введи ключ хозяина — кнопка Ключ вверху';
    return (error && error.message) || 'Не вышло.';
  }

  async function saveWork(id, root) {
    const button = root.querySelector('[data-save]');
    if (button) button.disabled = true;
    try {
      await live.patchPitch(id, formBody(root));
      workMessage(root, 'Сохранено', false);
      showToast('Сохранено', 'ok');
      await refresh();
    } catch (error) {
      workMessage(root, ownerHint(error), true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  let moving = false;

  function pitchNote(root) {
    return ((root && root.querySelector('#g-dock-note') || {}).value || '').trim();
  }

  function scrollPitch() {
    const scroller = document.querySelector('#gx-pg .pg-scroll');
    if (scroller) scroller.scrollTop = 0;
  }

  function finishReview() {
    const node = $('gx-pg');
    if (node) node.remove();
    if (listContext) openList(listContext.title, ideasOfKind(listContext.kind), listContext.kind);
  }

  async function moveWork(id, decision, root) {
    if (moving) return;
    moving = true;
    const button = root && root.querySelector(`[data-move="${decision}"]`);
    if (button) button.disabled = true;
    const note = pitchNote(root);
    const comment = decision === 'slag' && !note ? 'в шлак' : note;
    const before = allIdeas().find((item) => item.id === id);
    const from = before ? before.status : 'queue';
    const here = browseIds.indexOf(id);
    const rest = browseIds.filter((item) => item !== id);
    try {
      await live.decide(id, decision, comment, note);
      const text = decision === 'archive' ? 'Идея убрана в архив ·' : `Перенесено в ${MOVE_NAME[decision] || decision} ·`;
      const nextId = here >= 0 && here < rest.length ? rest[here] : '';
      showUndo(`${nextId ? '' : 'Все идеи разобраны. '}${text}`, async () => {
        const back = from === 'slag' ? ((before && (before.reason || before.comment)) || 'возврат') : '';
        await live.decide(id, from, back, '');
        if (!browseIds.includes(id)) browseIds.splice(Math.max(here, 0), 0, id);
        await refresh();
        const backIdea = allIdeas().find((item) => item.id === id);
        if (backIdea) {
          selectedId = backIdea.id;
          window.GorniloLiveIdea = backIdea;
          paintCard();
          if (listContext) openList(listContext.title, ideasOfKind(listContext.kind), listContext.kind);
          openLivePitch(true);
        }
        showToast('Возвращено на место', 'ok');
      }, 8000);
      browseIds = rest;
      await refresh();
      if (listContext) openList(listContext.title, ideasOfKind(listContext.kind), listContext.kind);
      const next = nextId && allIdeas().find((item) => item.id === nextId);
      if (next) {
        selectedId = next.id;
        window.GorniloLiveIdea = next;
        paintCard();
        openLivePitch(true);
        return;
      }
      finishReview();
    } catch (error) {
      if (button) button.disabled = false;
      workMessage(root, ownerHint(error), true);
    } finally {
      moving = false;
    }
  }

  function browse(step) {
    if (!browseIds.length) return;
    const current = browseIds.indexOf(window.GorniloLiveIdea && window.GorniloLiveIdea.id);
    const index = current < 0 ? 0 : (current + step + browseIds.length) % browseIds.length;
    const idea = allIdeas().find((item) => item.id === browseIds[index]);
    if (!idea) return;
    selectedId = idea.id;
    window.GorniloLiveIdea = idea;
    paintCard();
    openLivePitch(true);
  }

  function bindWork(root) {
    const save = root.querySelector('[data-save]');
    if (save) save.onclick = () => saveWork(save.getAttribute('data-save'), root);
    root.querySelectorAll('[data-move]').forEach((button) => {
      button.onclick = () => moveWork(save ? save.getAttribute('data-save') : '', button.getAttribute('data-move'), root);
    });
  }

  function ensureBrowse(idea) {
    if (!idea || browseIds.includes(idea.id)) return;
    const pool = idea.status === 'queue'
      ? list(state && state.queue)
      : idea.status === 'archive'
        ? list(state && state.archive)
        : list(folders()[idea.status]);
    browseIds = pool.map((item) => item.id);
    if (!browseIds.includes(idea.id)) browseIds = [idea.id, ...browseIds];
  }

  function dockHtml(idea) {
    const actions = [
      ['ready', 'Готовые', '1', 'q-ready'],
      ['puzzle', 'Пазлы', '2', 'q-puzzle'],
      ['rework', 'Доработка', '3', 'q-rework'],
      ['later', 'Отложено', '4', 'q-later'],
      ['slag', 'Шлак', '5', 'q-slag'],
    ];
    const buttons = actions.map(([id, label, key, cls]) => {
      const on = idea && idea.status === id;
      return `<button type="button" class="pg-act ${cls}" data-move="${id}" aria-pressed="${on ? 'true' : 'false'}" ${on ? 'disabled' : ''}><small>${key}</small>${label}</button>`;
    }).join('');
    return `<div class="pg-dock"><p id="g-work-msg"></p><div class="pg-acts">${buttons}<button type="button" class="pg-act q-archive" data-move="archive"><small>Del</small>Удалить</button></div><div class="pg-nav"><button type="button" data-browse="-1">← Назад</button><input id="g-dock-note" maxlength="200" placeholder="комментарий, можно пустым" aria-label="Комментарий к решению"><button type="button" data-browse="1">Следующая →</button><button type="button" id="g-edit-toggle">Править</button><button type="button" id="g-cross">Скрестить</button><button type="button" class="pz-open" id="g-pitch-jump">Питч</button><button type="button" id="g-edit-save" data-save="${esc(idea ? idea.id : '')}" hidden>Сохранить</button></div></div>`;
  }

  function openLivePitch(scroll) {
    const idea = window.GorniloLiveIdea;
    if (idea) ensureBrowse(idea);
    document.querySelectorAll('#gx-pg').forEach((old) => old.remove());
    const node = document.createElement('div');
    node.id = 'gx-pg';
    node.className = 'gx-pg on';
    node.setAttribute('role', 'region');
    node.setAttribute('aria-label', 'Идея');
    const row = idea && document.querySelector(`#dlg .g-card[data-live-id="${idea.id}"]`);
    const host = row || $('dlg') || document.body;
    host.appendChild(node);
    const here = browseIds.indexOf(idea && idea.id);
    const count = here >= 0 ? `${here + 1} из ${browseIds.length}` : '';
    node.innerHTML = `<div class="pg-in">${dockHtml(idea)}<div class="pg-scroll"><button type="button" class="pg-x" aria-label="Свернуть идею">✕</button><div class="pg-h"><span class="pg-tag">ПИТЧ ИДЕИ</span><b class="pg-count">${esc(count)}</b><h3>${esc(idea ? idea.title : '')}</h3></div>${renderPitch(idea, 'read')}${workForm(idea)}</div></div>`;
    const cross = node.querySelector('#g-cross');
    if (cross) cross.onclick = () => { const merge = $('c-merge'); if (merge) merge.click(); };
    if (scroll && row && row.scrollIntoView) row.scrollIntoView({ behavior: 'auto', block: 'start' });
    node.querySelectorAll('.pg-x').forEach((button) => {
      button.onclick = () => { node.remove(); };
    });
    node.querySelectorAll('[data-browse]').forEach((button) => {
      button.onclick = () => browse(Number(button.getAttribute('data-browse')));
    });
    node.querySelectorAll('[data-move]').forEach((button) => {
      button.onclick = () => moveWork(idea && idea.id, button.getAttribute('data-move'), node);
    });
    const edit = node.querySelector('#g-edit-toggle');
    const form = node.querySelector('#g-work');
    const save = node.querySelector('#g-edit-save');
    if (edit && form) {
      edit.onclick = () => {
        form.hidden = !form.hidden;
        if (save) save.hidden = form.hidden;
        edit.textContent = form.hidden ? 'Править' : 'Свернуть';
        edit.setAttribute('aria-pressed', form.hidden ? 'false' : 'true');
      };
    }
    if (save) save.onclick = () => saveWork(idea && idea.id, node);
    const dock = node.querySelector('.pg-dock');
    if (dock) dock.style.top = `calc(100dvh - ${Math.max(dock.offsetHeight, 72)}px)`;
    scrollPitch();
  }

  const HELP_STEPS = [
    'Включи Горнило переключателем в шапке. Пока он включён, идеи идут одна за другой.',
    'Слева выбери входы и направление лестницы.',
    'Сильные идеи мозг сам раскладывает по папкам и помечает «разложил мозг». В «Ждут твоего решения» лежат идеи, по которым мозгу нужен твой ответ.',
    'Открой идею в любой папке. Правь текст, напиши комментарий, перенеси в другую папку или верни из Шлака. Сохраняется сразу.',
    'Готовые — сильная законченная идея, самостоятельный проект.',
    'Пазлы — сильная идея, которая реально улучшает готовые проекты/идеи (технология, функция), сама по себе не реализуется.',
    'НА ДОРАБОТКУ — сильные идеи, которым нужны улучшения или новые идеи.',
    'Отложено — хорошие, но сейчас не до них, выбросить жалко.',
    'Шлак — не подходит ни под один критерий, бесполезная.',
    'Выключи Горнило, когда хватит. Если три цикла подряд сломаются, оно выключится само и напишет почему.',
  ];

  function closeHelp() {
    const node = $('g-help-box');
    if (node) node.hidden = true;
    try { localStorage.setItem('gornilo-help-seen', '1'); } catch (e) { /* приватный режим */ }
  }

  function openHelp() {
    let node = $('g-help-box');
    if (!node) {
      node = document.createElement('div');
      node.id = 'g-help-box';
      node.style.cssText = 'position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.62);display:flex;align-items:flex-start;justify-content:center;padding:48px 16px';
      document.body.appendChild(node);
    }
    node.hidden = false;
    node.innerHTML = `<div id="g-help-card" style="width:min(640px,100%);background:#0c161b;border:1px solid #ffb547;padding:20px 20px 24px;position:relative;max-height:calc(100vh - 96px);overflow:auto"><button type="button" id="g-help-x" aria-label="Закрыть" style="position:absolute;top:8px;right:8px;width:36px;height:36px;background:transparent;color:#ffb547;border:1px solid rgba(255,181,71,.5)">✕</button><h2 style="margin:0 0 12px;letter-spacing:.08em">Как работать</h2><ol style="margin:0;padding-left:20px;line-height:1.45">${HELP_STEPS.map((step) => `<li style="margin:8px 0">${step}</li>`).join('')}</ol></div>`;
    node.onclick = (event) => { if (event.target === node) closeHelp(); };
    const close = $('g-help-x');
    if (close) close.onclick = closeHelp;
  }

  function paintSwitch() {
    const settings = (state && state.settings) || {};
    const cycle = (state && state.cycle) || {};
    const power = $('g-power');
    const line = $('g-cycle');
    const wait = $('g-wait');
    if (power) {
      const on = settings.enabled === true;
      power.textContent = on ? 'Горнило включено' : 'Горнило выключено';
      power.setAttribute('aria-pressed', on ? 'true' : 'false');
      power.style.background = on ? '#145c45' : '#3a2422';
      power.style.color = on ? '#d8ffe8' : '#ffb4ae';
      power.style.border = on ? '1px solid #4be39a' : '1px solid #ff6b5e';
    }
    if (line) {
      if (cycle.autoStop && !settings.enabled) line.textContent = cycle.autoStop;
      else if (settings.enabled && (cycle.open || cycle.thinking || cycle.running)) line.textContent = `идёт цикл ${Math.max(cycle.today || 0, 1)} за сегодня`;
      else if (settings.enabled && state && state.nextCycleAt) {
        const left = Date.parse(state.nextCycleAt) - Date.now();
        if (left > 1000) {
          const seconds = Math.ceil(left / 1000);
          const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
          const ss = String(seconds % 60).padStart(2, '0');
          line.textContent = `следующий цикл через ${mm}:${ss}`;
        } else line.textContent = 'сейчас начнётся следующий цикл';
      } else line.textContent = '';
    }
    if (wait && state) {
      const queue = list(state.queue);
      wait.textContent = `Ждут решения: ${queue.length}`;
      wait.dataset.id = queue[0] ? queue[0].id : '';
      const next = $('g-next');
      if (next) next.textContent = queue[0] ? `следующая: ${queue[0].title}` : 'следующая: нет';
    }
    const mini = $('g-anim-mini');
    if (mini && state) {
      const on = settings.enabled === true;
      const queue = list(state.queue).length;
      mini.textContent = `${on ? 'Горнило включено' : 'Горнило выключено'} · ${line && line.textContent ? line.textContent : 'конвейер свёрнут'} · ждут: ${queue}`;
    }
  }

  let sortByScore = false;
  let browseIds = [];
  let listContext = null;
  let listReady = false;

  function ideaTime(idea) {
    return Date.parse((idea && (idea.updatedAt || idea.createdAt)) || '') || 0;
  }

  function scoreAvg(idea) {
    const scores = idea && idea.scores;
    if (!scores || typeof scores !== 'object') return null;
    const nums = Object.values(scores).map(Number).filter((value) => Number.isFinite(value));
    if (!nums.length) return null;
    return nums.reduce((sum, value) => sum + value, 0) / nums.length;
  }

  function sortIdeas(ideas) {
    const copy = ideas.slice();
    copy.sort((left, right) => {
      if (sortByScore) {
        const leftScore = scoreAvg(left);
        const rightScore = scoreAvg(right);
        if (leftScore == null && rightScore == null) return ideaTime(right) - ideaTime(left);
        if (leftScore == null) return 1;
        if (rightScore == null) return -1;
        if (rightScore !== leftScore) return rightScore - leftScore;
      }
      return ideaTime(right) - ideaTime(left);
    });
    return copy;
  }

  function projectChips(idea) {
    const parts = String((idea && idea.projects) || '').split(/[,;•\n]| · /).map((item) => item.trim()).filter(Boolean).slice(0, 4);
    if (!parts.length) return '<span class="g-chip">проект не указан</span>';
    return parts.map((item) => `<span class="g-chip">${esc(item)}</span>`).join('');
  }

  function mskLabel(idea) {
    const stamp = mskStamp(idea.updatedAt || idea.createdAt);
    const [year, month, day] = stamp.day.split('-');
    return `${day}.${month}.${year} ${stamp.clock} МСК`;
  }

  function openDialog(html) {
    const dlg = $('dlg');
    if (!dlg) return;
    dlg.innerHTML = `${html}<div class="it-b"><button type="button" id="dlg-x">Закрыть</button></div>`;
    dlg.classList.add('on', 'wide');
    const close = $('dlg-x');
    if (close) close.onclick = () => dlg.classList.remove('on');
  }

  function quickMoves(idea) {
    const actions = [
      ['ready', 'Готовые'],
      ['puzzle', 'Пазлы'],
      ['rework', 'Доработка'],
      ['later', 'Отложено'],
      ['slag', 'Шлак'],
      ['archive', 'Удалить'],
    ];
    const buttons = actions.filter(([id]) => id !== idea.status).map(([id, label]) => (
      `<button type="button" class="g-qbtn q-${id}" data-quick="${id}" data-id="${esc(idea.id)}">${label}</button>`
    )).join('');
    return `<span class="g-quick">${buttons}</span><span class="g-qerr" hidden></span>`;
  }

  function ideasOfKind(kind) {
    if (kind === 'queue') return list(state && state.queue);
    if (kind === 'archive') return list(state && state.archive);
    return list(folders()[kind]);
  }

  async function quickMove(button) {
    const id = button.getAttribute('data-id');
    const decision = button.getAttribute('data-quick');
    const card = button.closest('.g-card');
    const err = card && card.querySelector('.g-qerr');
    button.disabled = true;
    const before = allIdeas().find((item) => item.id === id);
    const from = before ? before.status : 'queue';
    const comment = decision === 'slag' ? ((before && (before.reason || before.comment)) || 'в шлак') : '';
    try {
      await live.decide(id, decision, comment, '');
      if (card) card.classList.add('g-leave');
      const text = decision === 'archive' ? 'Идея убрана в архив ·' : `Перенесено в ${MOVE_NAME[decision] || decision} ·`;
      showUndo(text, async () => {
        const back = from === 'slag' ? ((before && (before.reason || before.comment)) || 'возврат') : '';
        await live.decide(id, from, back, '');
        await refresh();
        if (listContext) openList(listContext.title, ideasOfKind(listContext.kind), listContext.kind);
        showToast('Возвращено на место', 'ok');
      }, 8000);
      await new Promise((resolve) => setTimeout(resolve, 280));
      await refresh();
      if (listContext) openList(listContext.title, ideasOfKind(listContext.kind), listContext.kind);
    } catch (error) {
      button.disabled = false;
      if (err) {
        err.hidden = false;
        err.textContent = ownerHint(error);
      } else showToast(ownerHint(error), 'bad');
    }
  }

  function ideaCards(ideas, kind) {
    const sorted = sortIdeas(ideas);
    browseIds = sorted.map((idea) => idea.id);
    if (!sorted.length) return '<p>Пусто.</p>';
    const rows = sorted.map((idea, index) => {
      const avg = scoreAvg(idea);
      const extra = kind === 'puzzle' ? improvesLine(idea) : kind === 'rework' ? (idea.missing || '') : kind === 'slag' ? (idea.reason || '') : '';
      const extraLabel = kind === 'puzzle' ? 'улучшает' : kind === 'rework' ? 'не хватает' : kind === 'slag' ? 'причина' : '';
      return `<div class="g-card" data-live-id="${esc(idea.id)}" role="button" tabindex="0"><span class="g-num">${index + 1}</span><span class="g-body"><b>${esc(idea.title)}</b><span class="g-ess">${esc(idea.essence || 'нет сути')}</span><span class="g-chips">${projectChips(idea)}</span>${extra ? `<span class="g-extra">${extraLabel}: ${esc(extra)}</span>` : ''}<span class="g-meta">${avg == null ? 'нет оценки' : `оценка ${avg.toFixed(1)}`} · ${esc(SRC_NAME[sourceOf(idea)] || 'источник не указан')} · ${mskLabel(idea)}</span>${quickMoves(idea)}</span></div>`;
    }).join('');
    return `<div class="g-sort"><button type="button" data-sort="new" class="${sortByScore ? '' : 'on'}">новые сверху</button><button type="button" data-sort="score" class="${sortByScore ? 'on' : ''}">по оценке</button></div>${rows}`;
  }

  function openList(title, ideas, kind) {
    listContext = { title, ideas: ideas.slice(), kind };
    const canClear = ['queue', 'ready', 'puzzle', 'rework', 'later', 'slag'].includes(kind);
    const clear = canClear
      ? `<p><button type="button" id="g-clear-open" data-clear="${esc(kind)}" ${ideas.length ? '' : 'disabled'} style="background:transparent;color:#8aa0bf;border:1px solid rgba(138,160,191,.45)">Очистить папку</button></p>`
      : '';
    openDialog(`<h4>${esc(title)} · ${ideas.length}</h4><p class="g-hint">${esc(FOLDER_HINT[kind] || '')}</p>${ideaCards(ideas, kind)}${clear}`);
    const dlg = $('dlg');
    if (!dlg) return;
    document.querySelectorAll('#gx-ov [data-live-folder]').forEach((node) => {
      node.classList.toggle('on', node.dataset.liveFolder === kind);
    });
    dlg.querySelectorAll('[data-quick]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        quickMove(button);
      });
    });
  }

  function askClear(kind, title, count) {
    const old = $('g-clear');
    if (old) old.remove();
    const box = document.createElement('div');
    box.id = 'g-clear';
    box.style.cssText = 'position:fixed;inset:0;z-index:95;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
    const word = count > 5 ? '<label>Введите слово «очистить»<input id="g-clear-word" autocomplete="off" style="width:100%;margin-top:6px"></label>' : '';
    box.innerHTML = `<div style="width:min(460px,100%);background:#0c161b;border:1px solid #ffb547;padding:16px"><p>Убрать все ${count} идей из папки ${esc(title)} в архив?</p>${word}<p id="g-clear-err" style="color:#ff8a84"></p><p style="display:flex;gap:8px;justify-content:flex-end"><button type="button" id="g-clear-no">Отмена</button><button type="button" id="g-clear-yes" style="background:#ff6b5e;color:#fff">Очистить</button></p></div>`;
    document.body.appendChild(box);
    const cancel = $('g-clear-no');
    if (cancel) cancel.focus();
    const close = () => box.remove();
    cancel.onclick = close;
    box.addEventListener('click', (event) => { if (event.target === box) close(); });
    $('g-clear-yes').onclick = async () => {
      const typed = ($('g-clear-word') || {}).value || '';
      if (count > 5 && typed.trim().toLowerCase() !== 'очистить') {
        $('g-clear-err').textContent = 'Введите слово «очистить».';
        return;
      }
      try {
        const result = await live.clearFolder(kind);
        close();
        const dlg = $('dlg');
        if (dlg) dlg.classList.remove('on');
        await refresh();
        showUndo('Папка очищена', async () => {
          await live.restoreFolder(kind, result.ids || []);
          await refresh();
          showToast('Папка возвращена', 'ok');
        });
      } catch (error) {
        $('g-clear-err').textContent = error.message || 'Не удалось очистить.';
      }
    };
  }

  function showFolder(index) {
    const keys = ['queue', 'ready', 'puzzle', 'later'];
    const groups = [list(state.queue), list(folders().ready), list(folders().puzzle), list(folders().later)];
    openList(FOLD_NAME[index] || 'ПАПКА', groups[index] || [], keys[index] || 'queue');
  }

  function showQueue() {
    openList(FOLD_NAME[0], list(state.queue), 'queue');
  }

  function showItog() {
    const queue = list(state && state.queue);
    const buckets = [
      ['ready', 'Готовые', list(folders().ready)],
      ['puzzle', 'Пазлы', list(folders().puzzle)],
      ['rework', 'НА ДОРАБОТКУ', list(folders().rework)],
      ['later', 'Отложено', list(folders().later)],
      ['slag', 'Шлак', list(folders().slag)],
    ];
    const today = buckets.map(([key, label, ideas]) => {
      const rows = ideas.filter(isToday);
      return {
        key,
        label,
        rows,
        owner: rows.filter((idea) => idea.decidedBy === 'owner').length,
        brain: rows.filter((idea) => idea.decidedBy === 'brain').length,
      };
    });
    const decided = today.reduce((sum, row) => sum + row.rows.length, 0);
    const total = decided + queue.length;
    const line = queue.length
      ? `решено ${decided} из ${total} · ждут решения: ${queue.length}`
      : `решено ${decided} из ${total} · очередь разобрана`;
    const itogHost = $('g-itog-body');
    if (itogHost) {
      const day = $('g-day');
      if (day) day.open = true;
    }
    const enabled = Boolean(state && state.settings && state.settings.enabled);
    const stamps = list(state && state.events).map((event) => Date.parse(event.at)).filter(Number.isFinite);
    const ago = stamps.length ? Math.max(0, Math.round((Date.now() - Math.max(...stamps)) / 60000)) : null;
    const status = enabled
      ? `Горнило включено — идеи идут непрерывно, последняя ${ago == null ? 'нет данных' : `${ago} мин назад`}`
      : 'Горнило выключено';
    const tiles = today.map((row) => `<div><b>${row.rows.length}</b><i>${row.label}</i><small>хозяин ${row.owner} · мозг ${row.brain}</small></div>`).join('');
    const next = queue.length ? '<button type="button" id="itog-next">к следующей</button>' : '';
    const itogHtml = `<h4>РАЗБОР ДНЯ · ИТОГ</h4><p id="itog-line">${esc(line)}</p><div class="it-g itog-live">${tiles}</div><p id="itog-status">${esc(status)}</p>${next}`;
    if (itogHost) itogHost.innerHTML = itogHtml;
    else openDialog(itogHtml);
    const button = $('itog-next');
    if (button) button.onclick = () => {
      const idea = queue[0];
      if (!idea) return;
      selectedId = idea.id;
      window.GorniloLiveIdea = idea;
      browseIds = queue.map((item) => item.id);
      paintCard();
      openLivePitch();
    };
  }

  window.GorniloHudHooks = window.GorniloHudHooks || {};
  window.GorniloHudHooks.openFolder = showFolder;
  window.GorniloHudHooks.openQueue = showQueue;
  window.GorniloHudHooks.openItog = showItog;
  window.GorniloHudHooks.openStore = () => openList('НА ДОРАБОТКУ', list(folders().rework), 'rework');
  window.GorniloHudHooks.openSlag = () => openList('ШЛАК', list(folders().slag), 'slag');
  window.GorniloHudHooks.paintAfter = paintCard;
  window.GorniloHudHooks.pickParticle = (particle) => {
    const idea = lookupIdea(particle);
    if (!idea) return;
    selectedId = idea.id;
    paintCard();
  };
  window.GorniloHudHooks.repaint = () => { if (state) paint(); };

  function actorFromIdea(idea, fate) {
    const input = sourceOf(idea);
    return {
      title: idea.title,
      fate: fate || idea.status || 'queue',
      input,
      reason: idea.reason || '',
      id: idea.id,
      color: COLOR[input] || NEUTRAL,
      srcName: SRC_NAME[input] || 'источник не указан',
      lane: LANE[input] == null ? 0 : LANE[input],
    };
  }

  function quoted(message) {
    const found = String(message || '').match(/«([^»]+)»/g) || [];
    return found.map((item) => item.slice(1, -1)).filter(Boolean);
  }

  function actorsFromEvent(event) {
    const titles = quoted(event.message);
    if (!titles.length) return [];
    const known = new Map(allIdeas().map((idea) => [idea.title, idea]));
    return titles.map((title) => {
      const idea = known.get(title);
      if (idea) return actorFromIdea(idea, idea.status === 'queue' ? 'queue' : idea.status);
      let fate = 'queue';
      if (event.type === 'judge' && /Шлак/.test(event.message)) fate = 'slag';
      else if (event.type === 'judge') fate = 'rework';
      else if (event.type === 'grain') fate = 'queue';
      const inputMatch = String(event.message).match(/^(notes|science|networks|market|literature)/);
      const input = inputMatch ? inputMatch[1] : '';
      return {
        title,
        fate,
        input,
        reason: fate === 'slag' || fate === 'rework' ? event.message : '',
        id: '',
        color: COLOR[input] || NEUTRAL,
        srcName: SRC_NAME[input] || 'источник не указан',
        lane: LANE[input] == null ? 0 : LANE[input],
      };
    });
  }

  function buildScript() {
    const events = list(state && state.events);
    let start = 0;
    events.forEach((event, index) => {
      if (event.type === 'cycle' || /Цикл/.test(event.message || '')) start = index;
    });
    const cycle = events.slice(start);
    const cast = [];
    cycle.forEach((event) => { actorsFromEvent(event).forEach((actor) => cast.push({ ...actor, event })); });
    allIdeas().forEach((idea) => {
      if (!cast.some((item) => item.title === idea.title)) cast.push(actorFromIdea(idea));
    });
    script = cast;
    replayIndex = 0;
    const stamp = cycle[0] && cycle[0].at;
    const badge = $('live-replay');
    if (badge) badge.textContent = stamp ? `повтор цикла ${mskStamp(stamp).clock}` : 'повтор цикла';
  }

  function plaqueFor(event) {
    let node = $('live-plaque');
    if (!node) {
      node = document.createElement('div');
      node.id = 'live-plaque';
      node.style.cssText = 'position:absolute;z-index:5;left:16px;top:46px;max-width:46%;background:rgba(8,14,20,.92);border:1px solid #ffd98a;color:#ffe6a8;padding:6px 8px;font:600 12.5px/1.35 Inter,Arial';
      const stage = $('stage');
      if (stage) stage.appendChild(node);
    }
    if (!event) { node.hidden = true; return; }
    let text = '';
    if (event.type === 'cross') text = `РОЖДАЕТСЯ · ${event.message}`;
    else if (event.type === 'editor') text = `было → стало · ${event.message}`;
    else if (event.type === 'judge') text = event.message;
    node.hidden = !text;
    node.textContent = text;
  }

  function spawn(actor, event) {
    if (!window.GorniloHudApi || !actor || !actor.title) return;
    window.GorniloHudApi.spawnSeed({
      live: 1,
      txt: actor.title,
      src: actor.lane,
      fate: actor.fate === 'archive' ? 'queue' : actor.fate,
      reason: actor.reason,
      color: actor.color,
      srcName: actor.srcName,
      id: actor.id,
      dur: 9,
    });
    plaqueFor(event || null);
  }

  function stepReplay() {
    if (!replaying || !script.length) return;
    const actor = script[replayIndex % script.length];
    replayIndex += 1;
    spawn(actor, actor.event || null);
  }

  function startReplay() {
    if (!gorniloOn()) {
      stopReplay(true);
      return;
    }
    if (!script.length) {
      replaying = false;
      paintChrome();
      return;
    }
    replaying = true;
    paintChrome();
    clearInterval(replayTimer);
    stepReplay();
    replayTimer = setInterval(stepReplay, 2600);
  }

  function stopReplay(silent) {
    replaying = false;
    clearInterval(replayTimer);
    replayTimer = null;
    if (!silent) paintChrome();
  }

  function noteLiveEvent(event) {
    if (!gorniloOn()) return;
    stopReplay();
    actorsFromEvent(event).forEach((actor) => spawn(actor, event));
    clearTimeout(quietTimer);
    quietTimer = setTimeout(startReplay, 12000);
  }

  async function refresh() {
    state = await live.state();
    await migrateLocalLadder();
    paint();
    buildScript();
    if (!gorniloOn()) stopReplay(true);
    else if (!replayTimer && !quietTimer) startReplay();
  }

  async function onRun() {
    if (launching) return;
    launching = true;
    paintRun();
    try {
      const result = await live.runCycle();
      const message = (result && result.message) || 'Цикл запущен';
      if (result && (result.already || result.status === 409)) showToast(`Занято. ${message}`, 'warn');
      else if (result && result.ok !== false) showToast(`Принято. ${message}`, 'ok');
      else showToast(`Ошибка. ${message}`, 'bad');
      await refresh();
    } catch (error) {
      const busy = error && (error.status === 409 || error.status === 429);
      showToast(`${busy ? 'Занято' : 'Ошибка'}. ${error.message || 'Сеть не ответила'}`, busy ? 'warn' : 'bad');
    } finally {
      launching = false;
      paintRun();
    }
  }

  function parkLabels() {
    const stage = $('stage');
    if (!stage) return;
    document.querySelectorAll('.gx-colh').forEach((node) => {
      if (node.parentElement !== stage) stage.appendChild(node);
    });
  }

  function placeFolds() {
    document.querySelectorAll('#gx-ov .gx-fold, #gx-ov .gx-bin').forEach((node) => {
      node.style.position = 'relative';
      node.style.left = 'auto';
      node.style.top = 'auto';
      node.style.right = 'auto';
      node.style.bottom = 'auto';
      node.style.width = 'auto';
      node.style.height = 'auto';
    });
  }

  function placeSources() {
    const host = $('g-sources');
    if (!host) return;
    const fresh = [...document.querySelectorAll('#gx-ov .gx-src')];
    const nodes = fresh.length ? fresh : [...host.querySelectorAll('.gx-src')];
    if (fresh.length) host.querySelectorAll('.gx-src').forEach((node) => node.remove());
    if (!host.querySelector('h4')) host.insertAdjacentHTML('afterbegin', '<h4>Входы</h4>');
    nodes.forEach((node) => {
      const title = (node.getAttribute('title') || '').split(' — ')[0].replace(/демо-?/gi, '').trim();
      const name = title.split(':')[0].trim();
      const desc = title.includes(':') ? title.slice(title.indexOf(':') + 1).trim() : '';
      const label = node.querySelector('.nm');
      if (label && name) label.textContent = name;
      let sub = node.querySelector('.sub');
      if (!sub && desc) {
        sub = document.createElement('span');
        sub.className = 'sub';
        if (label) label.after(sub);
      }
      if (sub) sub.textContent = desc;
      node.hidden = false;
      if (node.parentElement !== host) host.appendChild(node);
    });
  }

  function applyWorkbench() {
    if (document.body.dataset.ux) return;
    document.body.dataset.ux = '1';
    document.body.classList.add('gornilo-ux');
    if (!$('g-ux-style')) {
      const style = document.createElement('style');
      style.id = 'g-ux-style';
      style.textContent = 'html{overflow-x:clip;overflow-y:auto;height:auto}body.gornilo-ux{height:auto;overflow:visible}body.gornilo-ux .wrap,body.gornilo-ux #potok,body.gornilo-ux #gx,body.gornilo-ux .gx-main,body.gornilo-ux #pult,body.gornilo-ux #card{height:auto!important;max-height:none!important;overflow:visible!important;min-height:0}body.gornilo-ux header.hud{position:sticky;top:0;z-index:40;height:52px;margin:0;padding:0 8px;background:#060A14;overflow:visible}body.gornilo-ux header.hud>*:not(#g-livebar){display:none!important}body.gornilo-ux nav.topnav,body.gornilo-ux #potok>:not(#gx),body.gornilo-ux #potok~*,body.gornilo-ux section:not(#potok){display:none!important}body.gornilo-ux #g-livebar{display:flex!important;align-items:center;gap:6px;flex-wrap:nowrap;height:52px;overflow:visible;padding:0}body.gornilo-ux #g-brand{font-size:16px;letter-spacing:.04em;white-space:nowrap;flex:none}body.gornilo-ux #g-power,body.gornilo-ux #g-wait{min-height:32px;height:32px;padding:0 8px;font-size:13px;flex:none;white-space:nowrap;display:inline-flex;align-items:center}body.gornilo-ux #g-wait{background:#3a2a08;color:#ffd98a;border:1px solid #F2B84B;border-radius:8px;font-weight:800;text-decoration:none}body.gornilo-ux #g-next{color:#d5e6ea;font-size:13px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}body.gornilo-ux #live-status{flex:none;white-space:nowrap;font-size:12px;color:#8fb0b4}body.gornilo-ux #g-livebar .stamp{position:static!important;display:inline!important;margin:0;padding:0;border:0;background:transparent;font-size:10px;letter-spacing:0;white-space:nowrap;flex:none;color:#F2B84B}body.gornilo-ux #g-menu{position:relative;flex:none}body.gornilo-ux #g-menu summary{cursor:pointer;list-style:none;width:32px;height:32px;display:grid;place-items:center;border:1px solid #22324d;color:#d5e6ea}body.gornilo-ux #g-menu summary::-webkit-details-marker{display:none}body.gornilo-ux #g-menu .g-menu-pop{display:none}body.gornilo-ux #g-menu[open] .g-menu-pop{display:flex;flex-direction:column;gap:6px;position:absolute;top:36px;right:0;z-index:60;background:#0c121c;border:1px solid #22324d;padding:8px;min-width:160px}body.gornilo-ux #stage{position:relative;height:420px!important;min-height:420px;border:1px solid #22324d;box-shadow:none!important;overflow:hidden}body.gornilo-ux.gornilo-anim-shut #stage{height:90px!important;min-height:90px}body.gornilo-ux #g-cycle{position:absolute;left:12px;bottom:8px;z-index:5;color:#ffd98a;font-size:13px;pointer-events:none}body.gornilo-ux #g-anim-toggle{position:absolute;z-index:6;right:8px;top:8px;min-height:32px}body.gornilo-ux #g-anim-mini{display:none}body.gornilo-ux.gornilo-anim-shut #cv,body.gornilo-ux.gornilo-anim-shut #wires{visibility:hidden}body.gornilo-ux.gornilo-anim-shut #g-anim-mini{display:flex;align-items:center;height:90px;padding:0 12px;color:#ffd98a}body.gornilo-ux .gx-top,body.gornilo-ux .gx-ctl,body.gornilo-ux .gx-bottom,body.gornilo-ux .gx-leg,body.gornilo-ux #log-tg,body.gornilo-ux .gx-tabs,body.gornilo-ux #tour,body.gornilo-ux #toast,body.gornilo-ux #gx-brk,body.gornilo-ux .gx-colh{display:none!important}body.gornilo-ux #g-sources .gx-src{display:flex!important;position:relative!important;left:auto!important;top:auto!important;width:100%!important;max-width:100%;height:auto!important;min-height:48px;margin:4px 0;white-space:normal;flex-wrap:wrap;box-sizing:border-box}body.gornilo-ux #gx,body.gornilo-ux .gx-main,body.gornilo-ux #pult,body.gornilo-ux #card,body.gornilo-ux #g-sources{max-width:100%}body.gornilo-ux #gx #g-sources .gx-src .nm,body.gornilo-ux #gx #g-sources .gx-src .sub{display:block!important;white-space:normal!important;overflow:visible!important;text-overflow:clip!important;max-height:none!important;max-width:100%!important;overflow-wrap:anywhere!important}body.gornilo-ux #gx-ov{position:sticky;top:52px;z-index:30;display:flex!important;flex-wrap:wrap;gap:6px;height:auto;padding:6px 8px;background:#060A14;border-bottom:1px solid #22324d}body.gornilo-ux #gx-ov>:not(.gx-fold):not(.gx-bin){display:none!important}body.gornilo-ux #gx-ov .gx-fold,body.gornilo-ux #gx-ov .gx-bin{position:relative!important;left:auto!important;top:auto!important;right:auto!important;bottom:auto!important;width:auto!important;height:32px!important;min-height:32px;flex:1 1 120px;display:flex!important;align-items:center;justify-content:space-between;gap:6px;padding:0 8px;margin:0;border:1px solid #22324d;border-radius:6px;background:#0c121c;color:#d5e6ea;overflow:hidden}body.gornilo-ux #gx-ov .gx-fold.on,body.gornilo-ux #gx-ov .gx-bin.on{background:#145c45;color:#d8ffe8;border-color:#4be39a}body.gornilo-ux #gx-ov .ft,body.gornilo-ux #gx-ov .ftitles,body.gornilo-ux #gx-ov ul,body.gornilo-ux #gx-ov .fs,body.gornilo-ux #gx-ov .fl{display:none!important}body.gornilo-ux .gx-main{display:grid!important;grid-template-columns:minmax(360px,var(--split,32%)) 8px minmax(0,1fr)!important;grid-template-rows:auto!important;align-items:start}body.gornilo-ux #pult{grid-column:1;grid-row:1}body.gornilo-ux #g-split-h{grid-column:2;grid-row:1;cursor:col-resize;background:#1a2a33;min-height:80px}body.gornilo-ux #card{grid-column:3;grid-row:1;position:relative}body.gornilo-ux .g-block,body.gornilo-ux #pane-f,body.gornilo-ux #g-pane-spark{display:block}body.gornilo-ux #g-ask{white-space:normal;overflow:visible}body.gornilo-ux #g-sources{display:block;width:100%}body.gornilo-ux #g-sources .se-h{align-items:flex-start}body.gornilo-ux #g-sources .se-n b,body.gornilo-ux #g-sources .se-n small,body.gornilo-ux #dlg .g-body b{white-space:normal!important;overflow:visible!important;text-overflow:clip!important}body.gornilo-ux #dlg .g-ess{display:block;white-space:normal;overflow:visible}body.gornilo-ux #dlg,body.gornilo-ux #dlg.on{position:static!important;inset:auto!important;left:auto!important;top:auto!important;transform:none!important;width:auto!important;max-width:none!important;max-height:none!important;height:auto!important;overflow:visible!important;display:block!important;box-shadow:none;background:transparent;border:0;padding:0}body.gornilo-ux #gx-pg,body.gornilo-ux #gx-pg.on{position:static!important;inset:auto!important;display:block!important;overflow:visible!important;height:auto!important;max-height:none!important;width:auto!important;padding:8px 0!important;background:transparent!important}body.gornilo-ux #gx-pg .pg-in,body.gornilo-ux #gx-pg .pg-scroll{display:block!important;overflow:visible!important;max-height:none!important;height:auto!important;width:100%!important}body.gornilo-ux #gx-pg .pg-dock{position:sticky!important;top:calc(100dvh - 120px)!important;bottom:auto!important;z-index:12;padding:6px!important}body.gornilo-ux #gx-pg #g-work-msg{min-height:0;margin:0}@media (min-width:1100px){body.gornilo-ux #gx-pg .pg-acts{flex-wrap:nowrap}body.gornilo-ux #gx-pg .pg-act,body.gornilo-ux #gx-pg .pg-nav button{min-height:32px;padding:0 8px}}body.gornilo-ux #card>h4,body.gornilo-ux #card .gx-grab,body.gornilo-ux #card .c-act,body.gornilo-ux #card .gx-cbtn,body.gornilo-ux #card .gx-cfoot,body.gornilo-ux #card .gx-path,body.gornilo-ux #card .gx-hist,body.gornilo-ux #card #c-full,body.gornilo-ux #card #c-ed,body.gornilo-ux #card #c-pitch,body.gornilo-ux #card #c-ring{display:none!important}body.gornilo-ux #card #live-comment{display:block!important;width:100%}body.gornilo-ux #card #c-ax{display:grid!important}body.gornilo-ux #card #c-lin{display:block!important}body.gornilo-ux #g-pane-itog .gx-big,body.gornilo-ux #g-pane-itog .gx-kpis{position:static!important;display:grid!important;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;width:100%;height:auto!important}body.gornilo-ux #g-pane-itog .gx-kpi,body.gornilo-ux #g-pane-itog .gx-big>*{position:static!important;transform:none!important;width:auto!important;height:auto!important;max-width:none}body.gornilo-ux .spk{display:none!important}body.gornilo-ux #g-day,body.gornilo-ux #g-log{margin:8px;border:1px solid #22324d;background:#0c121c;padding:8px}body.gornilo-ux #g-day summary,body.gornilo-ux #g-log summary{cursor:pointer;font-weight:700;color:#ffd98a}body.gornilo-ux textarea,body.gornilo-ux input,body.gornilo-ux select{overflow:hidden}body.gornilo-ux #gx-bd{display:none!important}@media (max-width:1099px){body.gornilo-ux .gx-main{display:flex!important;flex-direction:column}body.gornilo-ux #card{order:1;position:static!important;left:auto!important;right:auto!important;bottom:auto!important;top:auto!important;transform:none!important;width:100%!important;height:auto!important;max-height:none!important}body.gornilo-ux #pult{order:2;width:100%}body.gornilo-ux #g-split-h{display:none}body.gornilo-ux #g-next,body.gornilo-ux #g-livebar .stamp,body.gornilo-ux #live-status{display:none!important}}body.gornilo-ux #gx-bd,body.gornilo-ux #gx-bd.on{display:none!important;pointer-events:none!important}';
      document.head.appendChild(style);
    }
    let anim = '';
    try { anim = localStorage.getItem('gornilo-anim') || ''; } catch (e) { anim = ''; }
    if (!anim) anim = 'open';
    document.body.classList.toggle('gornilo-anim-shut', anim === 'shut');
    const gx = $('gx');
    const stage = $('stage');
    const ov = $('gx-ov');
    const pult = $('pult');
    const main = document.querySelector('#gx .gx-main');
    const card = $('card');
    if (!gx || !stage || !pult || !main) return;
    gx.insertBefore(stage, main);
    if (ov) main.before(ov);
    const spark = document.createElement('div');
    spark.id = 'g-pane-spark';
    spark.className = 'g-block';
    pult.appendChild(spark);
    const seed = document.querySelector('.gx-seed');
    const paneS = $('pane-s');
    const paneF = $('pane-f');
    if (seed) spark.appendChild(seed);
    if (paneS) {
      paneS.hidden = false;
      const evening = document.createElement('details');
      evening.id = 'g-evening';
      evening.innerHTML = '<summary>Вечерний сброс</summary>';
      evening.appendChild(paneS);
      spark.appendChild(evening);
    }
    if (paneF) pult.appendChild(paneF);
    const sources = document.createElement('div');
    sources.id = 'g-sources';
    pult.appendChild(sources);
    const power = $('g-power');
    const bar = power && power.parentElement;
    if (bar && !$('g-brand')) {
      const brand = document.createElement('strong');
      brand.id = 'g-brand';
      brand.textContent = 'Горнило';
      bar.prepend(brand);
    }
    const wait = $('g-wait');
    if (wait && !$('g-next')) {
      const next = document.createElement('span');
      next.id = 'g-next';
      next.textContent = 'следующая: нет';
      wait.after(next);
    }
    const menu = document.createElement('details');
    menu.id = 'g-menu';
    menu.innerHTML = '<summary aria-label="Меню">☰</summary><div class="g-menu-pop"></div>';
    const pop = menu.querySelector('.g-menu-pop');
    ['#live-key', 'a[href="/simple"]', 'a[href="/theory"]', '#g-archive', '#g-help'].forEach((sel) => {
      const node = (bar && bar.querySelector(sel)) || document.querySelector(sel);
      if (node && pop) pop.appendChild(node);
    });
    if (bar) bar.appendChild(menu);
    const stamp = document.querySelector('header.hud .stamp') || document.querySelector('.stamp');
    if (stamp && bar) bar.appendChild(stamp);
    const cycle = $('g-cycle');
    if (cycle) stage.appendChild(cycle);
    const dlg = $('dlg');
    if (card && dlg) card.insertBefore(dlg, card.firstChild);
    const day = document.createElement('details');
    day.id = 'g-day';
    day.innerHTML = '<summary>Итог дня</summary>';
    const itog = document.createElement('div');
    itog.id = 'g-pane-itog';
    day.appendChild(itog);
    const itogBody = document.createElement('div');
    itogBody.id = 'g-itog-body';
    day.appendChild(itogBody);
    const big = document.querySelector('.gx-big');
    const kpis = document.querySelector('.gx-kpis');
    if (big) itog.appendChild(big);
    if (kpis) itog.appendChild(kpis);
    const itogBtn = $('b-itog');
    if (itogBtn) {
      itogBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        day.open = true;
      });
      itog.appendChild(itogBtn);
    }
    gx.appendChild(day);
    const logDetails = document.createElement('details');
    logDetails.id = 'g-log';
    logDetails.innerHTML = '<summary>Журнал</summary>';
    const last = document.createElement('div');
    last.id = 'g-last';
    last.textContent = 'журнал пуст';
    logDetails.appendChild(last);
    const log = $('log');
    if (log) logDetails.appendChild(log);
    const time = document.querySelector('.gx-time');
    if (time) logDetails.appendChild(time);
    gx.appendChild(logDetails);
    const handle = document.createElement('div');
    handle.id = 'g-split-h';
    handle.title = 'Потяните, чтобы изменить ширину панелей';
    main.appendChild(handle);
    let split = 32;
    try { split = Number(localStorage.getItem('gornilo-split')) || 32; } catch (e) { split = 32; }
    split = Math.min(70, Math.max(30, split));
    main.style.setProperty('--split', `${split}%`);
    handle.addEventListener('pointerdown', (event) => {
      if (window.innerWidth < 1100) return;
      event.preventDefault();
      const move = (ev) => {
        const rect = main.getBoundingClientRect();
        const pct = Math.min(70, Math.max(30, ((ev.clientX - rect.left) / rect.width) * 100));
        main.style.setProperty('--split', `${pct.toFixed(1)}%`);
        try { localStorage.setItem('gornilo-split', String(Math.round(pct))); } catch (e2) { /* память закрыта */ }
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.id = 'g-anim-toggle';
    toggle.textContent = anim === 'shut' ? 'развернуть конвейер' : 'свернуть';
    const mini = document.createElement('div');
    mini.id = 'g-anim-mini';
    stage.prepend(mini);
    stage.prepend(toggle);
    toggle.onclick = () => {
      const shut = !document.body.classList.contains('gornilo-anim-shut');
      document.body.classList.toggle('gornilo-anim-shut', shut);
      toggle.textContent = shut ? 'развернуть конвейер' : 'свернуть';
      try { localStorage.setItem('gornilo-anim', shut ? 'shut' : 'open'); } catch (e) { /* память закрыта */ }
      if (typeof layout === 'function') layout();
    };
    if (typeof renderSrcEd === 'function') renderSrcEd();
    placeSources();
    if (typeof layout === 'function') layout();
    window.addEventListener('resize', () => { if (typeof layout === 'function') layout(); });
  }
  function mount() {
    if (!$('g-fold-style')) {
      const style = document.createElement('style');
      style.id = 'g-fold-style';
      style.textContent = 'body.gornilo-live .gx-fold .fn{letter-spacing:.02em;white-space:normal;line-height:1.2}body.gornilo-live .gx-fold .fs,body.gornilo-live .gx-fold .fl{display:none}body.gornilo-live .gx-fold .ft{display:block;width:100%;margin-top:3px;padding:0;background:transparent;border:0;color:#d5e6ea;font:12px/1.3 "Segoe UI",sans-serif;text-align:left;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gx-dlg .g-hint{margin:0 0 8px;color:#8aa0bf;font-size:13px}.gx-dlg .g-sort{display:flex;gap:6px;margin:6px 0}.gx-dlg .g-sort button{background:transparent;color:#d5e6ea;border:1px solid rgba(80,220,210,.35)}.gx-dlg .g-sort button.on{background:#145c45;color:#d8ffe8;border-color:#4be39a}.gx-dlg .g-card{display:flex;gap:10px;width:100%;text-align:left;cursor:pointer;background:rgba(8,16,28,.72);border:1px solid rgba(80,220,210,.28);border-radius:6px;padding:8px 10px;margin:6px 0;color:#e7f6f8}.gx-dlg .g-card:hover{border-color:#3ee6d8;background:rgba(25,230,210,.1)}.gx-dlg .g-num{font:700 18px "JetBrains Mono",monospace;color:#ffd98a;min-width:1.6em}.gx-dlg .g-body{min-width:0;display:block}.gx-dlg .g-body b{display:block}.gx-dlg .g-ess{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#c5d5df;font-size:13px;font-weight:400}.gx-dlg .g-chips{display:block;margin-top:4px}.gx-dlg .g-chip{display:inline-block;margin:2px 4px 0 0;padding:1px 6px;border:1px solid rgba(242,184,75,.5);border-radius:99px;font-size:11px;color:#ffd98a}.gx-dlg .g-extra,.gx-dlg .g-meta{display:block;margin-top:4px;font-size:12px;color:#8aa0bf;font-weight:400}body.gornilo-live #gx .gx-top{display:flex;flex-wrap:wrap;align-items:flex-start;align-content:flex-start;gap:10px 16px}body.gornilo-live #gx .gx-top>:first-child{flex:1 1 320px;min-width:min(100%,280px);max-width:100%}body.gornilo-live #gx .gx-title{white-space:nowrap;letter-spacing:.06em}body.gornilo-live #gx .gx-title em{display:inline-block;margin:0 0 0 8px}body.gornilo-live #gx .gx-mode{display:block;max-width:none;white-space:normal}body.gornilo-live #gx .gx-big{flex:1 1 360px;align-self:center}body.gornilo-live #gx .gx-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px;flex:1 1 100%;width:auto;margin-left:0}body.gornilo-live #gx .gx-kpi{min-width:120px;max-width:100%;box-sizing:border-box;padding:8px 10px;overflow:hidden}body.gornilo-live #gx .gx-kpi b{display:block;font-size:22px;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}body.gornilo-live #gx .gx-kpi i{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;margin-top:4px;font-size:12px;line-height:1.25;white-space:normal;overflow:hidden;overflow-wrap:anywhere;word-break:break-word}body.gornilo-live #gx .gx-kpi .spk{display:none}.gx-dlg .itog-live{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}.gx-dlg .itog-live small{display:block;color:#8aa0bf;font-size:12px}body.gornilo-idle #cv{filter:saturate(.45) brightness(.62)}body.gornilo-idle #wires path.flow,body.gornilo-idle #gx .gx-seed input,body.gornilo-idle #gx .gx-colh.hero::after{animation-play-state:paused}#g-idle{position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);z-index:4;pointer-events:none;text-align:center;background:rgba(6,10,18,.78);border:1px solid rgba(255,181,71,.55);padding:14px 16px;max-width:min(440px,92%)}#g-idle p{margin:8px 0;color:#ffe6a8;font:700 16px/1.35 Inter,Arial}#g-idle button{pointer-events:auto;background:#145c45;color:#d8ffe8;border:1px solid #4be39a;padding:8px 14px;font-weight:700}#g-idle .g-breath{width:64px;height:64px;margin:0 auto;border-radius:50%;background:radial-gradient(circle,rgba(176,124,255,.6),transparent 70%);animation:gornilo-breath 7s ease-in-out infinite}@keyframes gornilo-breath{0%,100%{transform:scale(.9);opacity:.4}50%{transform:scale(1.08);opacity:.85}}#g-ask,#g-ask-spark{font:700 16px/1.35 Inter,Arial;color:#ffd98a}#g-ask{margin:0 0 10px}#g-ask-spark{flex:1 1 240px;margin:0}#gx .gx-lad li small{display:block;margin-top:2px;white-space:normal;font:400 12px/1.3 Inter,Arial;color:#d5e6ea}#gx .gx-lad li.on small{color:#fff}.gx-dlg .g-card{transition:opacity .28s ease,transform .28s ease}.gx-dlg .g-card.g-leave{opacity:0;transform:translateY(-8px)}.gx-dlg .g-quick{display:flex;flex-wrap:wrap;gap:4px;width:100%;margin-top:8px}.gx-dlg .g-qbtn{min-height:36px;padding:6px 8px;border-radius:6px;font:600 12px/1.15 Inter,Arial;cursor:pointer}.gx-dlg .q-ready{background:#145c45;color:#d8ffe8;border:1px solid #35F28A}.gx-dlg .q-puzzle{background:#3a2a08;color:#ffd98a;border:1px solid #F2B84B}.gx-dlg .q-rework{background:#2a2140;color:#f3e8ff;border:1px solid #B07CFF}.gx-dlg .q-later{background:#1a2433;color:#d5e6ea;border:1px solid #8AA0BF}.gx-dlg .q-slag{background:#3a1818;color:#ffd0cc;border:1px solid #ff8a84}.gx-dlg .q-archive{background:transparent;color:#ff8a84;border:1px solid #ff8a84}.gx-dlg .g-qerr:not([hidden]){display:block;width:100%;color:#ff8a84;font-size:12px;margin-top:4px}@media (max-width:480px){.gx-dlg .g-qbtn{flex:1 1 calc(50% - 4px)}}#lad li{cursor:pointer;pointer-events:auto}#lad li:hover{background:rgba(25,230,210,.1)}#g-ask-more{margin:8px 0}#g-ask-more textarea{width:100%;min-height:48px}#g-ask-err{color:#ff8a84;font-weight:700;min-height:1.2em}.g-pick{display:block;margin:3px 0;font-size:13px}';
      document.head.appendChild(style);
    }
    if (!$('g-pitch-style')) {
      const style = document.createElement('style');
      style.id = 'g-pitch-style';
      style.textContent = '.gx-pg.on{display:flex;align-items:stretch;justify-content:center;overflow:hidden;padding:16px}.gx-pg .pg-in{display:flex;flex-direction:column;width:min(920px,100%);max-height:calc(100vh - 32px);margin:0;padding:0;overflow:hidden}.gx-pg .pg-scroll{overflow:auto;flex:1 1 auto;min-height:0;padding:18px 22px 12px}.gx-pg .pg-count{float:right;color:#0F8F84;font:700 14px "JetBrains Mono",monospace}.gx-pg .pg-dock{position:sticky;bottom:0;flex:none;background:#f4fbfb;border-top:1px solid #9BDDD6;padding:8px 10px 10px;z-index:3}.gx-pg #g-work-msg{min-height:1.2em;margin:0 0 6px;font-weight:700}.gx-pg .pg-acts,.gx-pg .pg-nav{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.gx-pg .pg-nav{margin-top:6px}.gx-pg .pg-act,.gx-pg .pg-nav button{min-height:40px;padding:6px 10px;border-radius:6px;font:600 13px/1.15 Inter,Arial;cursor:pointer}.gx-pg .pg-act small{font:700 11px "JetBrains Mono",monospace;margin-right:4px;opacity:.75}.gx-pg .pg-act:disabled{opacity:.55;cursor:default}.gx-pg #g-dock-note{flex:1 1 180px;min-height:40px;border:1px solid #9BDDD6;border-radius:6px;padding:8px 10px;background:#fff;color:#10222b}.gx-pg #g-work{margin-top:14px}.gx-pg #g-work[hidden],.gx-pg #g-edit-save[hidden]{display:none}.gx-pg #g-work label{display:block;margin-top:8px;font-weight:700;color:#10222b}.gx-pg #g-work textarea{display:block;width:100%;min-height:52px;margin-top:4px;background:#fff;color:#10222b;border:1px solid #9BDDD6;padding:8px;font-weight:400}.gx-pg .q-ready{background:#145c45;color:#d8ffe8;border:1px solid #35F28A}.gx-pg .q-puzzle{background:#3a2a08;color:#ffd98a;border:1px solid #F2B84B}.gx-pg .q-rework{background:#2a2140;color:#f3e8ff;border:1px solid #B07CFF}.gx-pg .q-later{background:#1a2433;color:#d5e6ea;border:1px solid #8AA0BF}.gx-pg .q-slag{background:#3a1818;color:#ffd0cc;border:1px solid #ff8a84}.gx-pg .q-archive{background:transparent;color:#c0392b;border:1px solid #ff8a84}@media (max-width:480px){.gx-pg.on{padding:0}.gx-pg .pg-in{width:100%;max-height:100vh;border-radius:0}.gx-pg .pg-acts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}.gx-pg .pg-nav{display:grid;grid-template-columns:1fr 1fr}.gx-pg #g-dock-note{grid-column:1 / -1}.gx-pg .pg-act,.gx-pg .pg-nav button{min-height:40px}}';
      document.head.appendChild(style);
    }
    const header = document.querySelector('header.hud');
    if (header && !$('live-run')) {
      const bar = document.createElement('div');
      bar.id = 'g-livebar';
      bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px';
      bar.innerHTML = '<button type="button" id="g-archive" style="background:transparent;color:#8aa0bf;border:1px solid rgba(138,160,191,.45)">Архив</button><button type="button" id="g-power" aria-pressed="false" style="font-size:18px;font-weight:800;padding:10px 16px;background:#3a2422;color:#ffb4ae;border:1px solid #ff6b5e">Горнило выключено</button><button type="button" id="g-help" aria-label="Как работать" style="width:44px;height:44px;font-size:22px;background:transparent;color:#ffb547;border:1px solid rgba(255,181,71,.6)">?</button><strong id="g-cycle" style="color:#ffd98a"></strong><a href="#gx-q" id="g-wait" style="color:#ffb547;font-weight:800">ждут твоего решения: 0</a><button type="button" id="live-key" style="background:transparent;color:#3ee6d8;border:1px solid rgba(80,220,210,.4)">Ключ</button><a href="/simple">Простой вид</a><a href="/theory">Теория</a><span id="live-status" style="color:#8fb0b4"></span>';
      header.appendChild(bar);
    }
    if (!$('live-replay')) {
      const badge = document.createElement('div');
      badge.id = 'live-replay';
      badge.hidden = true;
      badge.style.cssText = 'position:absolute;z-index:6;right:12px;top:8px;font:600 12px "JetBrains Mono",monospace;color:#ffd98a;background:rgba(8,14,20,.88);border:1px solid rgba(255,217,138,.45);padding:4px 8px';
      const stage = $('stage');
      if (stage) stage.appendChild(badge);
    }
    if ($('c-dec') && !$('live-why')) {
      const why = document.createElement('input');
      why.id = 'live-why';
      why.placeholder = 'почему? можно пропустить';
      why.hidden = true;
      why.style.cssText = 'width:100%;margin-top:6px;background:#0d1a1e;color:#eaf7f8;border:1px solid rgba(62,230,216,.35);border-radius:3px;padding:8px';
      $('c-dec').appendChild(why);
    }
    if ($('c-dec') && !$('live-comment')) {
      const box = document.createElement('textarea');
      box.id = 'live-comment';
      box.placeholder = 'Комментарий к решению';
      box.style.cssText = 'width:100%;margin-top:6px;background:#0d1a1e;color:#eaf7f8;border:1px solid rgba(62,230,216,.35);border-radius:3px;padding:8px';
      $('c-dec').appendChild(box);
    }
    const archiveButton = $('g-archive');
    if (archiveButton) archiveButton.addEventListener('click', () => openList('АРХИВ', list(state && state.archive), 'archive'));
    $('g-power').addEventListener('click', () => {
      if (!state) return;
      const settings = structuredClone(state.settings);
      settings.enabled = settings.enabled !== true;
      live.saveSettings(settings).then(refresh).catch((error) => showToast(`Ошибка. ${error.message}`, 'bad'));
    });
    $('g-help').addEventListener('click', openHelp);
    $('g-wait').addEventListener('click', (event) => {
      event.preventDefault();
      const id = event.currentTarget.dataset.id;
      const idea = allIdeas().find((item) => item.id === id) || list(state && state.queue)[0];
      if (!idea) return;
      selectedId = idea.id;
      window.GorniloLiveIdea = idea;
      paintCard();
      const queue = $('gx-q');
      if (queue) queue.scrollIntoView({ behavior: 'smooth', block: 'center' });
      openLivePitch();
    });
    setInterval(paintSwitch, 1000);
    try {
      if (localStorage.getItem('gornilo-help-seen') !== '1') openHelp();
    } catch (e) { /* память браузера закрыта */ }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const help = $('g-help-box');
      if (help && !help.hidden) {
        closeHelp();
        event.stopPropagation();
      }
    }, true);
    document.addEventListener('keydown', (event) => {
      const pitch = $('gx-pg');
      if (!pitch || !pitch.classList.contains('on') || event.repeat) return;
      const tag = event.target && event.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const idea = window.GorniloLiveIdea;
      if (!idea) return;
      const keys = { Digit1: 'ready', Digit2: 'puzzle', Digit3: 'rework', Digit4: 'later', Digit5: 'slag' };
      const handled = keys[event.code] || event.key === 'Delete' || event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.code === 'KeyE';
      if (!handled) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (keys[event.code]) moveWork(idea.id, keys[event.code], pitch);
      else if (event.key === 'Delete') moveWork(idea.id, 'archive', pitch);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') browse(event.key === 'ArrowLeft' ? -1 : 1);
      else {
        const toggle = pitch.querySelector('#g-edit-toggle');
        if (toggle) toggle.click();
      }
    }, true);
    const waitButton = $('bg-waitb');
    if (waitButton) waitButton.onclick = (event) => { event.preventDefault(); showQueue(); };
    if ($('live-run')) $('live-run').addEventListener('click', onRun);
    $('live-key').addEventListener('click', async () => {
      const value = window.prompt('Ключ хозяина', live.getToken() || '');
      if (!value) return;
      try {
        await live.checkToken(value.trim());
        live.setToken(value.trim());
        showToast('Принято. Ключ сохранён', 'ok');
      } catch (error) {
        showToast(`Ошибка. ${error.message || 'Ключ не подошёл'}`, 'bad');
      }
    });
    const cta = document.querySelector('a.cta');
    if (cta) cta.addEventListener('click', (event) => {
      event.preventDefault();
      const queue = $('gx-q');
      if (queue) queue.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showQueue();
    });
    document.addEventListener('click', (event) => {
      const clearButton = event.target.closest && event.target.closest('[data-clear]');
      if (clearButton && listContext) {
        event.preventDefault();
        event.stopPropagation();
        askClear(clearButton.getAttribute('data-clear'), listContext.title, listContext.ideas.length);
        return;
      }
      const sortButton = event.target.closest && event.target.closest('[data-sort]');
      if (sortButton && listContext) {
        event.preventDefault();
        event.stopPropagation();
        sortByScore = sortButton.getAttribute('data-sort') === 'score';
        openList(listContext.title, listContext.ideas, listContext.kind);
        return;
      }
      const pitchButton = event.target.closest && event.target.closest('#c-pz, .pz-open');
      if (pitchButton) {
        event.preventDefault();
        event.stopImmediatePropagation();
        openLivePitch();
        return;
      }
      if (event.target.closest && event.target.closest('[data-quick], #gx-pg')) return;
      const row = event.target.closest && event.target.closest('[data-live-id]');
      if (row && state) {
        selectedId = row.getAttribute('data-live-id');
        const idea = allIdeas().find((item) => item.id === selectedId);
        if (idea) window.GorniloLiveIdea = idea;
        paintCard();
        paintQueue();
        if (idea && event.target.closest('#dlg, .gx-bin, .gx-fold .ft')) {
          event.preventDefault();
          event.stopPropagation();
          openLivePitch();
        }
      }
      if (event.target.closest && event.target.closest('#q-nx')) {
        const queue = list(state && state.queue);
        if (!queue.length) return;
        const index = Math.max(0, queue.findIndex((idea) => idea.id === selectedId));
        selectedId = queue[(index + 1) % queue.length].id;
        paintCard();
        paintQueue();
      }
    }, true);
    const seed = $('gx-seed');
    const seedBtn = $('b-seed');
    function flySpark(text) {
      const from = seed.getBoundingClientRect();
      const stage = $('stage') || document.body;
      const to = stage.getBoundingClientRect();
      const spark = document.createElement('div');
      spark.textContent = text.split(/\s+/).slice(0, 4).join(' ');
      spark.style.cssText = 'position:fixed;z-index:80;left:' + from.left + 'px;top:' + from.top + 'px;padding:6px 10px;border-radius:99px;background:#ffe38a;color:#1a1203;font:700 13px sans-serif;box-shadow:0 0 18px #ffd45a;pointer-events:none;transition:transform .7s ease,opacity .7s ease';
      document.body.appendChild(spark);
      requestAnimationFrame(() => {
        spark.style.transform = 'translate(' + (to.left + to.width * 0.42 - from.left) + 'px,' + (to.top + to.height * 0.48 - from.top) + 'px) scale(.7)';
        spark.style.opacity = '0.15';
      });
      setTimeout(() => spark.remove(), 800);
      if (window.GorniloHudApi && window.GorniloHudApi.spawnSeed) {
        window.GorniloHudApi.spawnSeed({ live: 1, txt: text, fate: 'queue', src: 0, srcName: 'от хозяина', color: '#F2B84B', pin: 1, dur: 7 });
      }
    }
    async function throwSeed() {
      const text = seed && seed.value.trim();
      if (!text || seedBtn.disabled) return;
      seedBtn.disabled = true;
      try {
        const result = await live.addSeed(text);
        flySpark(text);
        const stamp = mskStamp(result.at || new Date().toISOString());
        const off = state && state.settings && state.settings.enabled ? '' : ' Зерно в очереди, включи Горнило, чтобы оно шло дальше само.';
        const queued = result.queued ? ' Цикл уже идёт — зерно первое в следующем.' : '';
        showToast(`Зерно принято, ${stamp.clock} МСК.${queued}${off}`, 'ok');
        seed.value = '';
        await refresh();
        const idea = allIdeas().find((item) => item.id === result.id);
        if (idea) {
          selectedId = idea.id;
          window.GorniloLiveIdea = idea;
          paintCard();
        }
      } catch (error) {
        showToast(`Ошибка. ${error.message || 'Не удалось положить зерно'}. Текст на месте.`, 'bad');
      } finally {
        seedBtn.disabled = false;
      }
    }
    if (seedBtn) seedBtn.addEventListener('click', throwSeed);
    if (seed) seed.addEventListener('keydown', (event) => { if (event.key === 'Enter') throwSeed(); });
    const range = $('divr');
    if (range) {
      range.addEventListener('change', () => {
        if (!diversityReady || !state) return;
        const value = Number(range.value);
        const diversity = value < 34 ? 'close' : value < 67 ? 'mixed' : 'incompatible';
        const settings = structuredClone(state.settings);
        settings.diversity = diversity;
        const label = $('divr-v');
        if (label) label.textContent = diversity === 'close' ? 'близкие' : diversity === 'incompatible' ? 'несовместимые' : 'смешанные';
        live.saveSettings(settings).then(refresh).catch((error) => showToast(`Ошибка. ${error.message}`, 'bad'));
      });
    }
    window.GorniloHudHooks.onDecide = function (code) {
      const idea = window.GorniloLiveIdea;
      const decision = MAP_DEC[code];
      if (!idea || !decision) return;
      const comment = ($('live-comment') || {}).value || '';
      const why = ($('live-why') || {}).value || '';
      live.decide(idea.id, decision, comment, why).then(refresh).catch((error) => showToast(`Ошибка. ${error.message}`, 'bad'));
    };
    applyWorkbench();
  }

  mount();
  bindNarrow();
  bindLadder();
  const ladNode = $('lad');
  if (ladNode) {
    new MutationObserver(() => {
      if (ladNode.innerHTML === askHtml) return;
      paintAsk();
    }).observe(ladNode, { childList: true });
  }
  paintLink();
  refresh().then(() => {
    diversityReady = true;
    live.stream((event) => {
      const key = `${event.at}|${event.message}`;
      if (!seenEvents.has(key)) {
        seenEvents.add(key);
        if (state && Array.isArray(state.events)) state.events.push(event);
        paintJournal();
        noteLiveEvent(event);
      }
      if (event.type === 'done' || event.type === 'queue' || event.type === 'judge' || event.type === 'editor' || event.type === 'request' || event.type === 'decision') {
        refresh().catch(() => {});
      }
    }, (status) => {
      online = status === 'online';
      paintLink();
      paintRun();
    });
  }).catch(() => {
    online = false;
    paintLink();
    const badge = document.querySelector('.gx-title .ex');
    if (badge) badge.textContent = 'ЖИВОЙ ПОТОК · нет связи с сервером';
  });
}());
