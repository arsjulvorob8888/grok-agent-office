// Очередь и журнал. С DATABASE_URL — Postgres (таблицы создаются сами).
// Без него — память процесса. Диск бесплатного Render при рестарте пустой.

const MEMORY_NOTE =
  'Хранилище в памяти процесса. Диск бесплатного Render стирается при перезапуске, засыпании и новом деплое — без DATABASE_URL очередь и журнал пропадут.';

const POSTGRES_NOTE =
  'Очередь и журнал пишутся в Postgres. Пустые пульсы остаются только в памяти, чтобы база могла засыпать.';

const LOG_LIMIT = 200;

function publicError(err) {
  const raw = err && err.message ? String(err.message) : 'неизвестная ошибка';
  return raw.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://***').slice(0, 300);
}

function newId() {
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sslModeOf(connectionString) {
  try {
    return (new URL(connectionString).searchParams.get('sslmode') || '').toLowerCase();
  } catch (_) {
    const match = /(?:\?|&)sslmode=([^&]*)/i.exec(connectionString);
    return match ? decodeURIComponent(match[1]).toLowerCase() : '';
  }
}

// Как в Кремле: sslmode убираем из строки и задаём ssl сами, чтобы Neon
// с sslmode=require шифровал канал и не требовал проверки сертификата.
function connectionConfig(connectionString) {
  const mode = sslModeOf(connectionString);
  let stripped = connectionString;
  try {
    const url = new URL(connectionString);
    url.searchParams.delete('sslmode');
    url.searchParams.delete('uselibpqcompat');
    stripped = url.toString();
  } catch (_) { /* исходную строку в лог не пишем */ }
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

function createMemoryStore(note) {
  const ideas = [];
  const logs = [];
  return {
    mode: 'memory',
    note,
    ideas,
    logs,
    async addIdea(text) {
      const now = new Date().toISOString();
      const item = {
        id: newId(),
        text,
        stage: 'intake',
        createdAt: now,
        updatedAt: now,
      };
      ideas.push(item);
      return item;
    },
    nextActionable() {
      return ideas
        .filter((item) => item.stage !== 'ready')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0] || null;
    },
    async updateStage(id, stage) {
      const item = ideas.find((row) => row.id === id);
      if (!item) throw new Error('Идея не найдена.');
      item.stage = stage;
      item.updatedAt = new Date().toISOString();
      return item;
    },
    async addLog(message, options = {}) {
      const entry = { at: new Date().toISOString(), message: String(message) };
      logs.push(entry);
      if (logs.length > LOG_LIMIT) logs.splice(0, logs.length - LOG_LIMIT);
      return entry;
    },
    listIdeas() {
      return ideas.slice();
    },
    listLog() {
      return logs.slice();
    },
    async close() {},
  };
}

async function ensureSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gornilo_ideas (
      id text PRIMARY KEY,
      idea_text text NOT NULL,
      stage text NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gornilo_log (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL,
      message text NOT NULL
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS gornilo_ideas_created
      ON gornilo_ideas (created_at)
  `);
}

function mapIdea(row) {
  return {
    id: row.id,
    text: row.idea_text,
    stage: row.stage,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function createPostgresStore(pool, hydrated) {
  const memory = createMemoryStore(POSTGRES_NOTE);
  memory.mode = 'postgres';
  memory.ideas.push(...hydrated.ideas);
  memory.logs.push(...hydrated.logs);

  memory.addIdea = async (text) => {
    const now = new Date().toISOString();
    const id = newId();
    await pool.query(
      `INSERT INTO gornilo_ideas (id, idea_text, stage, created_at, updated_at)
       VALUES ($1, $2, 'intake', $3, $3)`,
      [id, text, now],
    );
    const item = {
      id,
      text,
      stage: 'intake',
      createdAt: now,
      updatedAt: now,
    };
    memory.ideas.push(item);
    return item;
  };

  memory.updateStage = async (id, stage) => {
    const item = memory.ideas.find((row) => row.id === id);
    if (!item) throw new Error('Идея не найдена.');
    const updatedAt = new Date().toISOString();
    const result = await pool.query(
      `UPDATE gornilo_ideas SET stage = $2, updated_at = $3 WHERE id = $1`,
      [id, stage, updatedAt],
    );
    if (result.rowCount !== 1) throw new Error('Идея не обновилась в базе.');
    item.stage = stage;
    item.updatedAt = updatedAt;
    return item;
  };

  memory.addLog = async (message, options = {}) => {
    const entry = { at: new Date().toISOString(), message: String(message) };
    memory.logs.push(entry);
    if (memory.logs.length > LOG_LIMIT) memory.logs.splice(0, memory.logs.length - LOG_LIMIT);
    if (options.persist !== false) {
      await pool.query(
        `INSERT INTO gornilo_log (at, message) VALUES ($1, $2)`,
        [entry.at, entry.message],
      );
    }
    return entry;
  };

  memory.close = async () => {
    await pool.end();
  };

  return memory;
}

async function loadPostgres(pool) {
  const ideas = await pool.query(
    `SELECT id, idea_text, stage, created_at, updated_at
       FROM gornilo_ideas
      ORDER BY created_at ASC, id ASC`,
  );
  const logs = await pool.query(
    `SELECT at, message
       FROM gornilo_log
      ORDER BY id DESC
      LIMIT $1`,
    [LOG_LIMIT],
  );
  return {
    ideas: ideas.rows.map(mapIdea),
    logs: logs.rows.map((row) => ({
      at: new Date(row.at).toISOString(),
      message: row.message,
    })).reverse(),
  };
}

async function openStore(options = {}) {
  const raw = options.databaseUrl !== undefined
    ? options.databaseUrl
    : process.env.DATABASE_URL;
  const databaseUrl = typeof raw === 'string' ? raw.trim() : '';
  if (!databaseUrl) return createMemoryStore(MEMORY_NOTE);

  let pg;
  try {
    pg = require('pg');
  } catch (_) {
    return createMemoryStore(
      'DATABASE_URL задан, но модуль pg не установлен. Очередь держится в памяти. Поставьте зависимости: npm install в каталоге gornilo.',
    );
  }

  const pool = new pg.Pool(connectionConfig(databaseUrl));
  pool.on('error', (err) => {
    console.error(`Сбой простоя Postgres: ${publicError(err)}`);
  });
  try {
    await pool.query('SELECT 1');
    await ensureSchema(pool);
    const hydrated = await loadPostgres(pool);
    console.log(`Хранилище: Postgres, идей ${hydrated.ideas.length}, записей журнала ${hydrated.logs.length}.`);
    return createPostgresStore(pool, hydrated);
  } catch (err) {
    await pool.end().catch(() => {});
    const note = `DATABASE_URL задан, но база не ответила. Очередь в памяти до следующего запуска. ${publicError(err)}`;
    console.error(note);
    return createMemoryStore(note);
  }
}

module.exports = {
  MEMORY_NOTE,
  POSTGRES_NOTE,
  openStore,
  publicError,
  connectionConfig,
};
