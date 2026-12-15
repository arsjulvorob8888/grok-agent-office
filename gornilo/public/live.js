// Контракт GorniloLive 1 для страницы и для будущего HUD.
// GorniloLive.createClient({ base, token, storage, fetch })
//   state()                 GET /api/state
//   settings()              GET /api/settings
//   saveSettings(settings)  PUT /api/settings
//   runCycle()              POST /api/cycle
//   addNote(text)           POST /api/notes
//   deleteNote(id)          DELETE /api/notes/:id
//   decide(id, decision, comment)
//     decision: ready | puzzle | later | rework | archive
//   checkToken(token)       POST /api/auth/check
//   brainNext()             GET /api/brain/next
//   brainResult(body)       POST /api/brain/result
//   setToken(value) / getToken()  localStorage ключ gornilo-token
//   stream(onEvent)         SSE /api/events, событие pipeline: { type, message, at }
// Запись и мозг требуют Authorization: Bearer. Чтение состояния публичное.
// Схема внешнего мозга: gornilo/BRAIN.md

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GorniloLive = api;
}(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  function memoryStorage() {
    const data = new Map();
    return {
      getItem(key) { return data.has(key) ? data.get(key) : null; },
      setItem(key, value) { data.set(key, String(value)); },
    };
  }

  function createClient(options) {
    const opts = options || {};
    const base = opts.base || '';
    const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : memoryStorage());
    const fetchImpl = opts.fetch || fetch;

    function token() {
      if (typeof opts.token === 'function') return opts.token() || '';
      if (typeof opts.token === 'string') return opts.token;
      try { return storage.getItem('gornilo-token') || ''; } catch (_) { return ''; }
    }

    async function send(method, pathname, body, forceToken) {
      const headers = { Accept: 'application/json' };
      const key = forceToken !== undefined ? forceToken : token();
      if (key) headers.Authorization = `Bearer ${key}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetchImpl(base + pathname, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await response.json();
      if (!response.ok) {
        const error = new Error((json && json.error) || 'Ошибка запроса');
        error.status = response.status;
        throw error;
      }
      return json;
    }

    return {
      contract: 'gornilo-live-1',
      state: () => send('GET', '/api/state'),
      settings: () => send('GET', '/api/settings'),
      saveSettings: (settings) => send('PUT', '/api/settings', { settings }),
      runCycle: () => send('POST', '/api/cycle', {}),
      addNote: (text) => send('POST', '/api/notes', { text }),
      addSeed: (text) => send('POST', '/api/seeds', { text }),
      deleteNote: (id) => send('DELETE', `/api/notes/${encodeURIComponent(id)}`),
      decide: (id, decision, comment, why) => send('POST', '/api/decisions', { id, decision, comment: comment || '', why: why || '' }),
      clearFolder: (status) => send('POST', `/api/folders/${encodeURIComponent(status)}/clear`, { confirm: true }),
      restoreFolder: (status, ids) => send('POST', `/api/folders/${encodeURIComponent(status)}/restore`, { ids }),
      patchPitch: (id, body) => send('PATCH', `/api/pitch/${encodeURIComponent(id)}`, body),
      checkToken: (value) => send('POST', '/api/auth/check', { token: value }, value),
      brainNext: () => send('GET', '/api/brain/next'),
      brainResult: (body) => send('POST', '/api/brain/result', body),
      setToken(value) {
        try { storage.setItem('gornilo-token', value || ''); } catch (_) { /* приватный режим */ }
      },
      getToken: token,
      stream(onEvent, onStatus) {
        if (typeof EventSource !== 'function') {
          if (onStatus) onStatus('offline');
          return { close() {} };
        }
        const source = new EventSource(`${base}/api/events`);
        source.onopen = () => { if (onStatus) onStatus('online'); };
        source.onerror = () => { if (onStatus) onStatus('offline'); };
        source.addEventListener('pipeline', (event) => {
          try { onEvent(JSON.parse(event.data)); } catch (_) { /* битое событие пропускаем */ }
        });
        return { close() { source.close(); } };
      },
    };
  }

  return { createClient };
}));
