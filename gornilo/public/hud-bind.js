// Связывает HUD v17 с живым API. Визуал страницы не заменяет.
(function () {
  const live = window.GorniloLive && window.GorniloLive.createClient();
  if (!live) return;
  const MAP_SRC = { 0: 'notes', 1: 'science', 2: 'networks', 3: 'market' };
  const MAP_DEC = { 1: 'ready', 2: 'puzzle', 3: 'later', x: 'archive' };
  let state = null;
  let demo = true;
  let launching = false;
  let toastTimer = null;
  let diversityReady = false;

  function esc(value) {
    return String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }
  function $(id) { return document.getElementById(id); }

  function showToast(text, kind) {
    let toast = $('live-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'live-toast';
      toast.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:80;width:min(640px,calc(100% - 32px));background:#102226;color:#e7fff9;border:1px solid #3ee6d8;border-radius:4px;padding:16px 44px 16px 16px;cursor:pointer;box-shadow:0 12px 40px rgba(0,0,0,.45)';
      toast.innerHTML = '<button type="button" data-live-x aria-label="Закрыть" style="position:absolute;top:8px;right:8px;background:transparent;color:#ffb547;border:1px solid rgba(255,181,71,.5);width:32px;height:32px">✕</button><p id="live-toast-text" style="margin:0"></p>';
      document.body.appendChild(toast);
      toast.addEventListener('click', () => { toast.hidden = true; });
    }
    toast.style.borderColor = kind === 'bad' ? '#ff6b5e' : kind === 'warn' ? '#ffb547' : '#3ee6d8';
    $('live-toast-text').textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 7000);
  }

  function paintRun() {
    const run = $('live-run');
    if (!run) return;
    const cycle = (state && state.cycle) || {};
    if (launching) {
      run.disabled = true;
      run.innerHTML = '<span style="display:inline-block;width:12px;height:12px;border:2px solid rgba(7,16,20,.35);border-top-color:#071014;border-radius:50%;animation:spin .7s linear infinite;vertical-align:-2px;margin-right:6px"></span> Запускаю…';
      return;
    }
    run.disabled = Boolean(cycle.running);
    run.textContent = 'Запустить цикл';
    const status = $('live-status');
    if (!status || !state) return;
    const llm = state.llm || {};
    if (!llm.configured && cycle.thinking) status.textContent = 'мозг думает…';
    else if (!llm.configured && cycle.requestedAt) status.textContent = `внешний мозг · заявка ждёт · ближайший ${cycle.nextRunLabel || ''}`;
    else status.textContent = llm.configured ? (llm.model || 'нейросеть') : 'внешний мозг';
    const lamp = document.querySelector('header.hud .lamp, #netpill i');
    if (!llm.configured && cycle.thinking && lamp) lamp.style.background = '#ffb547';
  }

  function paint() {
    if (demo || !state) return;
    const idea = (state.queue || [])[0] || null;
    window.GorniloLiveIdea = idea;
    const title = $('c-t');
    if (title) title.textContent = idea ? idea.title : 'Очередь пуста';
    const full = $('c-fullb');
    if (full) {
      full.innerHTML = idea
        ? `<p><b>Суть.</b> ${esc(idea.essence)}</p><p><b>Задача.</b> ${esc(idea.task)}</p><p><b>Разбор.</b> ${esc(idea.analysis)}</p><p><b>Плюсы.</b> ${esc(idea.pros)}</p><p><b>Минусы.</b> ${esc(idea.cons)}</p><p><b>В делах.</b> ${esc(idea.projects)}</p><p><b>Первый шаг.</b> ${esc(idea.firstStep)}</p>`
        : '<p>В очереди нет идей.</p>';
    }
    const mini = $('c-pitch');
    if (mini && idea) mini.textContent = idea.essence || '';
    const wait = $('bg-wait');
    if (wait) wait.textContent = String((state.queue || []).length);
    const folds = document.querySelectorAll('#gx-ov .gx-fold .fk');
    const counts = [
      (state.queue || []).length,
      ((state.folders || {}).ready || []).length,
      ((state.folders || {}).puzzle || []).length,
      ((state.folders || {}).later || []).length,
    ];
    folds.forEach((node, index) => { if (counts[index] != null) node.textContent = String(counts[index]); });
    const slag = document.querySelector('#gx-ov .gx-bin.slag .bh b');
    if (slag) slag.textContent = String(((state.folders || {}).slag || []).length);
    const badge = document.querySelector('.gx-title .ex');
    if (badge) badge.textContent = 'ЖИВОЙ ПОТОК';
    const head = document.querySelector('#card h4');
    if (head && head.firstChild) head.firstChild.textContent = 'КАРТОЧКА ИДЕИ · ЖИВАЯ ';
    const lad = $('lad');
    if (lad && state.settings && !lad.dataset.busy) {
      lad.innerHTML = state.settings.ladder.map((item) => `<li><button type="button" data-live-lad="${esc(item.id)}">${esc(item.title)}</button></li>`).join('');
    }
    paintRun();
  }

  async function refresh() {
    state = await live.state();
    demo = false;
    paint();
  }

  async function onRun() {
    if (launching) return;
    launching = true;
    paintRun();
    try {
      const result = await live.runCycle();
      if (result && result.woke) showToast(result.message, 'ok');
      else if (result && result.missingKey) showToast(result.message, result.already ? 'warn' : 'ok');
      else showToast('Цикл запущен', 'ok');
      await refresh();
    } catch (error) {
      const text = error && error.status ? error.message : 'Сеть не ответила';
      showToast(text, 'bad');
    } finally {
      launching = false;
      paintRun();
    }
  }

  function mount() {
    const header = document.querySelector('header.hud');
    if (header && !$('live-run')) {
      const bar = document.createElement('div');
      bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px';
      bar.innerHTML = '<button type="button" id="live-run">Запустить цикл</button><button type="button" id="live-key" style="background:transparent;color:#3ee6d8;border:1px solid rgba(80,220,210,.4)">Ключ</button><a href="/simple">Простой вид</a><a href="/theory">Теория</a><span id="live-status" style="color:#8fb0b4"></span>';
      header.appendChild(bar);
    }
    if ($('c-dec') && !$('live-comment')) {
      const box = document.createElement('textarea');
      box.id = 'live-comment';
      box.placeholder = 'Комментарий к решению';
      box.style.cssText = 'width:100%;margin-top:6px;background:#0d1a1e;color:#eaf7f8;border:1px solid rgba(62,230,216,.35);border-radius:3px;padding:8px';
      $('c-dec').appendChild(box);
    }
    const style = document.createElement('style');
    style.textContent = '@keyframes spin{to{transform:rotate(360deg)}}';
    document.head.appendChild(style);
    $('live-run').addEventListener('click', onRun);
    $('live-key').addEventListener('click', async () => {
      const value = window.prompt('Ключ хозяина', live.getToken() || '');
      if (!value) return;
      try {
        await live.checkToken(value.trim());
        live.setToken(value.trim());
        showToast('Ключ сохранён', 'ok');
      } catch (error) {
        showToast(error.message || 'Ключ не подошёл', 'bad');
      }
    });
    const seed = $('gx-seed');
    const seedBtn = $('b-seed');
    async function throwSeed() {
      const text = seed && seed.value.trim();
      if (!text || demo) return;
      try {
        await live.addNote(text);
        showToast('Зерно принято в заметки', 'ok');
      } catch (error) {
        showToast(error.message || 'Не удалось положить зерно', 'bad');
      }
    }
    if (seedBtn) seedBtn.addEventListener('click', throwSeed);
    if (seed) seed.addEventListener('keydown', (event) => { if (event.key === 'Enter') throwSeed(); });
    document.addEventListener('click', (event) => {
      const toggle = event.target.closest && event.target.closest('[data-st]');
      if (toggle && state && state.settings) {
        const index = Number(toggle.dataset.st);
        const id = MAP_SRC[index];
        if (!id) return;
        const enabled = window.GorniloHudApi ? true : true;
        const settings = structuredClone(state.settings);
        const input = settings.inputs.find((item) => item.id === id);
        if (!input) return;
        input.enabled = !input.enabled;
        live.saveSettings(settings).then(refresh).catch((error) => showToast(error.message, 'bad'));
      }
      const lad = event.target.closest && event.target.closest('[data-live-lad]');
      if (lad && state) {
        const settings = structuredClone(state.settings);
        settings.focus = { mode: 'one', ids: [lad.dataset.liveLad] };
        live.saveSettings(settings).then(refresh).catch((error) => showToast(error.message, 'bad'));
      }
    }, true);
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
        live.saveSettings(settings).then(refresh).catch((error) => showToast(error.message, 'bad'));
      });
    }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const toast = $('live-toast');
      if (toast && !toast.hidden) { toast.hidden = true; return; }
      const dlg = $('dlg');
      if (dlg && dlg.classList.contains('on')) dlg.classList.remove('on');
    }, true);
    const dlg = $('dlg');
    if (dlg) dlg.addEventListener('click', (event) => { if (event.target === dlg) dlg.classList.remove('on'); });
    window.GorniloHudHooks.paintAfter = paint;
    window.GorniloHudHooks.onDecide = function (code) {
      const idea = window.GorniloLiveIdea;
      const decision = MAP_DEC[code];
      if (!idea || !decision || demo) return;
      const comment = ($('live-comment') || {}).value || '';
      live.decide(idea.id, decision, comment).then(refresh).catch((error) => showToast(error.message, 'bad'));
    };
  }

  function markDemo() {
    demo = true;
    const badge = document.querySelector('.gx-title .ex');
    if (badge && badge.textContent.indexOf('демо') < 0) badge.textContent = `${badge.textContent} · демо`;
  }

  mount();
  refresh().then(() => {
    diversityReady = true;
    const range = $('divr');
    if (range && state && state.settings) {
      range.value = state.settings.diversity === 'close' ? '15' : state.settings.diversity === 'incompatible' ? '85' : '60';
    }
    Object.entries(MAP_SRC).forEach(([index, id]) => {
      const input = state.settings.inputs.find((item) => item.id === id);
      if (!input || !window.GorniloHudApi) return;
    });
    if (window.GorniloHudApi) window.GorniloHudApi.log('<b>Живые данные</b>: очередь и папки с сервера. Поток частиц идёт как в макете.');
    live.stream((event) => {
      if (window.GorniloHudApi) {
        window.GorniloHudApi.logNow(`<b>${esc(event.message)}</b>`);
        const src = event.type === 'judge' ? 2 : event.type === 'queue' ? 0 : 1;
        try {
          window.GorniloHudApi.spawnSeed({ txt: String(event.message || '').slice(0, 80), src, tag: { dir: 'mind', usr: 1 } });
        } catch (_) { /* поток уже рисуется сам */ }
      }
      if (event.type === 'done' || event.type === 'queue' || event.type === 'judge') refresh().catch(() => {});
    });
  }).catch(() => { markDemo(); });
}());
