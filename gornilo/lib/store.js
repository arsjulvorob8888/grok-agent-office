// Состояние целиком: Postgres, если задан DATABASE_URL, иначе JSON-файл.
// Диск бесплатного Render стирается при перезапуске и засыпании.

const fs = require('fs');
const path = require('path');
const { defaultState, normalizeState, clone } = require('./defaults');

const FILE_NOTE = 'Хранилище — JSON-файл на диске процесса. Диск бесплатного Render стирается при перезапуске, засыпании и новом деплое: без DATABASE_URL очередь и настройки пропадут.';

function publicError(err) {
  const raw = err && err.message ? String(err.message) : 'неизвестная ошибка';
  return raw
    .replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://***')
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '***')
    .slice(0, 300);
}

function sslModeOf(connectionString) {
  try {
    return (new URL(connectionString).searchParams.get('sslmode') || '').toLowerCase();
  } catch (_) {
    const match = /(?:\?|&)sslmode=([^&]*)/i.exec(connectionString);
    return match ? decodeURIComponent(match[1]).toLowerCase() : '';
  }
}

function connectionConfig(connectionString) {
  const mode = sslModeOf(connectionString);
  let stripped = connectionString;
  try {
    const url = new URL(connectionString);
    url.searchParams.delete('sslmode');
    url.searchParams.delete('uselibpqcompat');
    stripped = url.toString();
  } catch (_) { /* строку подключения в лог не пишем */ }
  const cfg = {
    connectionString: stripped,
    max: 2,
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 10000,
    keepAlive: true,
  };
  if (mode === 'disable') cfg.ssl = false;
  else if (mode === 'verify-full' || mode === 'verify-ca') cfg.ssl = { rejectUnauthorized: true };
  else if (mode) cfg.ssl = { rejectUnauthorized: false };
  return cfg;
}

function wrap(state, mode, note, persist, close) {
  let current = state;
  let chain = Promise.resolve();
  return {
    mode,
    note,
    read() {
      return clone(current);
    },
    update(mutator) {
      const run = chain.then(async () => {
        const next = clone(current);
        await mutator(next);
        current = next;
        await persist(current);
        return clone(current);
      });
      chain = run.then(() => {}, () => {});
      return run;
    },
    close: close || (async () => {}),
  };
}

async function writeJson(file, state) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(state), 'utf8');
  await fs.promises.rename(tmp, file);
}

async function openFile(file, note) {
  let state = defaultState();
  let usedNote = note || FILE_NOTE;
  try {
    const raw = await fs.promises.readFile(file, 'utf8');
    state = normalizeState(JSON.parse(raw));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      usedNote = `Файл состояния не прочитан, начат новый. ${FILE_NOTE}`;
      state = defaultState();
    }
  }
  return wrap(state, 'file', usedNote, (next) => writeJson(file, next));
}

async function openPostgres(pool, hydrated, note) {
  const store = wrap(hydrated, 'postgres', note, async (next) => {
    await pool.query(
      `INSERT INTO gornilo_doc (id, body, updated_at)
       VALUES ('state', $1::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()`,
      [JSON.stringify(next)],
    );
  }, async () => {
    await pool.end();
  });
  return store;
}

async function ensureSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gornilo_doc (
      id text PRIMARY KEY,
      body jsonb NOT NULL,
      updated_at timestamptz NOT NULL
    )
  `);
}

function defaultDataFile() {
  if (process.env.GORNILO_DATA_FILE && process.env.GORNILO_DATA_FILE.trim()) {
    return process.env.GORNILO_DATA_FILE.trim();
  }
  return path.join(__dirname, '..', 'data', 'state.json');
}

async function openStore(options = {}) {
  const raw = options.databaseUrl !== undefined ? options.databaseUrl : process.env.DATABASE_URL;
  const databaseUrl = typeof raw === 'string' ? raw.trim() : '';
  const file = options.dataFile || defaultDataFile();
  if (!databaseUrl) return openFile(file);

  let pg;
  try {
    pg = require('pg');
  } catch (_) {
    return openFile(file, `DATABASE_URL задан, но модуль pg не установлен. ${FILE_NOTE}`);
  }

  const pool = new pg.Pool(connectionConfig(databaseUrl));
  pool.on('error', (err) => {
    console.error(`Сбой простоя Postgres: ${publicError(err)}`);
  });
  try {
    await pool.query('SELECT 1');
    await ensureSchema(pool);
    const found = await pool.query(`SELECT body FROM gornilo_doc WHERE id = 'state'`);
    const hydrated = found.rows.length ? normalizeState(found.rows[0].body) : defaultState();
    if (!found.rows.length) {
      await pool.query(
        `INSERT INTO gornilo_doc (id, body, updated_at) VALUES ('state', $1::jsonb, now())`,
        [JSON.stringify(hydrated)],
      );
    }
    console.log('Хранилище: Postgres.');
    return openPostgres(pool, hydrated, 'Очередь, лестница и журнал лежат в Postgres.');
  } catch (err) {
    await pool.end().catch(() => {});
    const note = `DATABASE_URL задан, но база не ответила. Пишу в JSON-файл. ${publicError(err)} ${FILE_NOTE}`;
    console.error(note);
    return openFile(file, note);
  }
}

module.exports = {
  FILE_NOTE,
  openStore,
  publicError,
  connectionConfig,
  defaultDataFile,
};
