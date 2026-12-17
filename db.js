// Lapisan database: PostgreSQL (Neon di Vercel, atau Postgres lokal)
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!connectionString) console.warn('⚠️  DATABASE_URL belum diatur — API akan gagal sampai database dihubungkan.');

const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(connectionString || '') || /host=\//.test(connectionString || '');
const pool = new Pool({
  connectionString,
  ssl: connectionString && !isLocal ? { rejectUnauthorized: false } : undefined,
  max: 5,
  idleTimeoutMillis: 10_000,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role_title TEXT DEFAULT 'IT Support',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  client TEXT DEFAULT '',
  url TEXT DEFAULT '',
  folder_path TEXT DEFAULT '',
  repo_url TEXT DEFAULT '',
  tech_stack TEXT DEFAULT '',
  hosting TEXT DEFAULT '',
  status TEXT DEFAULT 'aktif',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  category TEXT DEFAULT 'Lainnya',
  priority TEXT DEFAULT 'sedang',
  status TEXT DEFAULT 'todo',
  deadline TEXT,
  requester TEXT DEFAULT '',
  location TEXT DEFAULT '',
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  deadline_flags INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id, status, deadline);
CREATE TABLE IF NOT EXISTS reminders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  note TEXT DEFAULT '',
  remind_at TEXT NOT NULL,
  repeat TEXT DEFAULT 'none',
  done INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rem_due ON reminders(done, remind_at);
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT DEFAULT '',
  type TEXT DEFAULT 'info',
  link TEXT DEFAULT '',
  is_read INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS project_files (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  blob_url TEXT NOT NULL,
  size BIGINT DEFAULT 0,
  mime TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
`;

// Skema dibuat sekali per cold start (aman dijalankan berulang)
let ready;
const init = () => (ready ||= pool.query(SCHEMA).catch((e) => { ready = null; throw e; }));

// Postgres mengembalikan COUNT/SUM/BIGINT sebagai string — ubah ke number
const fix = (row) => {
  if (!row) return row;
  for (const k of Object.keys(row)) {
    if (typeof row[k] === 'string' && /^(c|total|selesai|size|total_size|file_count|open_tasks|unread)$/.test(k)) row[k] = Number(row[k]);
  }
  return row;
};

async function all(text, params = []) {
  await init();
  const r = await pool.query(text, params);
  return r.rows.map(fix);
}
async function get(text, params = []) {
  return (await all(text, params))[0];
}
async function run(text, params = []) {
  await init();
  const r = await pool.query(text, params);
  return { changes: r.rowCount, rows: r.rows };
}

module.exports = { all, get, run, pool, init };
