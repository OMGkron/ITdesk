// ITDesk — SaaS pencatat pekerjaan IT Support
// Backend: Express + PostgreSQL + Vercel Blob. Lokal: npm start · Vercel: api/index.js
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const { handleUpload } = require('@vercel/blob/client');
const { del: blobDel } = require('@vercel/blob');
const db = require('./db');

const SESSION_DAYS = 30;
const MAX_UPLOAD_MB = 50;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- helpers ----------
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const now = () => new Date().toISOString();
const isISO = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const toISO = (s) => (s && isISO(s) ? new Date(s).toISOString() : null);
const str = (v, max = 5000) => (v == null ? '' : String(v).trim().slice(0, max));
const pick = (v, allowed, def) => (allowed.includes(v) ? v : def);
const id = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);

const TASK_STATUS = ['todo', 'proses', 'pending', 'selesai', 'batal'];
const TASK_PRIORITY = ['rendah', 'sedang', 'tinggi', 'kritis'];
const TASK_CATEGORY = ['Hardware', 'Software', 'Jaringan', 'Website', 'Akun & Email', 'Printer', 'Server', 'Lainnya'];
const REPEAT = ['none', 'daily', 'weekly', 'monthly'];
const PROJECT_STATUS = ['aktif', 'maintenance', 'arsip'];

const notify = (userId, title, body, type = 'info', link = '') =>
  db.run('INSERT INTO notifications (user_id, title, body, type, link, is_read, created_at) VALUES ($1,$2,$3,$4,$5,0,$6)', [
    userId, title, body, type, link, now(),
  ]);

// ---------- auth ----------
async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.run('INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,$3)', [token, userId, expires]);
  res.cookie('sid', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: !!process.env.VERCEL || process.env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 864e5,
  });
}

async function currentUser(req) {
  const token = req.cookies.sid;
  if (!token) return null;
  const row = await db.get(
    `SELECT u.id, u.name, u.email, u.role_title, s.expires_at FROM sessions s
     JOIN users u ON u.id = s.user_id WHERE s.token = $1`,
    [token]
  );
  if (!row) return null;
  if (row.expires_at < now()) {
    await db.run('DELETE FROM sessions WHERE token = $1', [token]);
    return null;
  }
  return { id: row.id, name: row.name, email: row.email, role_title: row.role_title };
}

const auth = h(async (req, res, next) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'Belum login atau sesi berakhir' });
  req.user = user;
  next();
});

app.post('/api/auth/register', h(async (req, res) => {
  const name = str(req.body.name, 100);
  const email = str(req.body.email, 200).toLowerCase();
  const password = String(req.body.password || '');
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Nama dan email valid wajib diisi' });
  if (password.length < 6) return res.status(400).json({ error: 'Password minimal 6 karakter' });
  if (await db.get('SELECT 1 FROM users WHERE email = $1', [email])) return res.status(409).json({ error: 'Email sudah terdaftar' });
  const hash = bcrypt.hashSync(password, 10);
  const u = await db.get(
    'INSERT INTO users (name, email, password_hash, role_title, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [name, email, hash, 'IT Support', now()]
  );
  await createSession(res, u.id);
  await notify(u.id, 'Selamat datang di ITDesk 👋', 'Mulai catat pekerjaan pertamamu dari menu Pekerjaan.', 'info', '#/tasks');
  res.json({ ok: true });
}));

app.post('/api/auth/login', h(async (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  const user = await db.get('SELECT * FROM users WHERE email = $1', [email]);
  if (!user || !bcrypt.compareSync(String(req.body.password || ''), user.password_hash))
    return res.status(401).json({ error: 'Email atau password salah' });
  await createSession(res, user.id);
  res.json({ ok: true });
}));

app.post('/api/auth/logout', h(async (req, res) => {
  if (req.cookies.sid) await db.run('DELETE FROM sessions WHERE token = $1', [req.cookies.sid]);
  res.clearCookie('sid');
  res.json({ ok: true });
}));

// ---------- cron (Vercel Cron, cadangan harian) ----------
app.get('/api/cron', h(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });
  await runScheduler();
  res.json({ ok: true });
}));

// ---------- upload token Vercel Blob (dipanggil oleh browser & webhook Blob) ----------
app.post('/api/blob/upload', h(async (req, res) => {
  const json = await handleUpload({
    body: req.body,
    request: req,
    onBeforeGenerateToken: async (pathname, clientPayload) => {
      const user = await currentUser(req);
      if (!user) throw new Error('Belum login');
      const { projectId } = JSON.parse(clientPayload || '{}');
      if (!(await db.get('SELECT 1 FROM projects WHERE id = $1 AND user_id = $2', [id(projectId), user.id])))
        throw new Error('Proyek tidak ditemukan');
      return {
        maximumSizeInBytes: MAX_UPLOAD_MB * 1024 * 1024,
        addRandomSuffix: true,
        tokenPayload: JSON.stringify({ userId: user.id, projectId: id(projectId) }),
      };
    },
    onUploadCompleted: async () => {}, // file dicatat oleh browser lewat POST /api/projects/:id/files
  });
  res.json(json);
}));

app.use('/api', auth);

app.get('/api/me', (req, res) => res.json(req.user));

app.put('/api/me', h(async (req, res) => {
  const name = str(req.body.name, 100) || req.user.name;
  const role = str(req.body.role_title, 100) || 'IT Support';
  if (req.body.new_password) {
    const u = await db.get('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!bcrypt.compareSync(String(req.body.old_password || ''), u.password_hash))
      return res.status(400).json({ error: 'Password lama salah' });
    if (String(req.body.new_password).length < 6) return res.status(400).json({ error: 'Password baru minimal 6 karakter' });
    await db.run('UPDATE users SET password_hash = $1 WHERE id = $2', [bcrypt.hashSync(String(req.body.new_password), 10), req.user.id]);
  }
  await db.run('UPDATE users SET name = $1, role_title = $2 WHERE id = $3', [name, role, req.user.id]);
  res.json({ ok: true });
}));

app.get('/api/meta', (req, res) => res.json({ TASK_STATUS, TASK_PRIORITY, TASK_CATEGORY, REPEAT, PROJECT_STATUS, MAX_UPLOAD_MB }));

// ---------- tasks (pekerjaan) ----------
function taskInput(b, ex = {}) {
  return {
    title: str(b.title ?? ex.title, 200),
    description: str(b.description ?? ex.description),
    category: pick(b.category ?? ex.category, TASK_CATEGORY, 'Lainnya'),
    priority: pick(b.priority ?? ex.priority, TASK_PRIORITY, 'sedang'),
    status: pick(b.status ?? ex.status, TASK_STATUS, 'todo'),
    deadline: b.deadline !== undefined ? toISO(b.deadline) : ex.deadline ?? null,
    requester: str(b.requester ?? ex.requester, 200),
    location: str(b.location ?? ex.location, 200),
    project_id: b.project_id !== undefined ? id(b.project_id) || null : ex.project_id ?? null,
  };
}
async function ownedProject(userId, pid) {
  if (!pid) return null;
  return (await db.get('SELECT id FROM projects WHERE id = $1 AND user_id = $2', [pid, userId])) ? pid : null;
}

app.get('/api/tasks', h(async (req, res) => {
  const { status, q, category, sort } = req.query;
  const args = [req.user.id];
  const p = (v) => (args.push(v), `$${args.length}`);
  let sql = 'SELECT t.*, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.user_id = $1';
  if (status === 'terlambat') sql += ` AND t.status NOT IN ('selesai','batal') AND t.deadline IS NOT NULL AND t.deadline < ${p(now())}`;
  else if (status === 'aktif') sql += ` AND t.status NOT IN ('selesai','batal')`;
  else if (TASK_STATUS.includes(status)) sql += ` AND t.status = ${p(status)}`;
  if (category && TASK_CATEGORY.includes(category)) sql += ` AND t.category = ${p(category)}`;
  if (q) {
    const like = p(`%${q}%`);
    sql += ` AND (t.title ILIKE ${like} OR t.description ILIKE ${like} OR t.requester ILIKE ${like} OR t.location ILIKE ${like})`;
  }
  sql +=
    sort === 'baru'
      ? ' ORDER BY t.created_at DESC'
      : ` ORDER BY CASE WHEN t.status IN ('selesai','batal') THEN 1 ELSE 0 END, t.deadline IS NULL, t.deadline ASC, t.created_at DESC`;
  res.json(await db.all(sql, args));
}));

app.post('/api/tasks', h(async (req, res) => {
  const t = taskInput(req.body);
  if (!t.title) return res.status(400).json({ error: 'Judul pekerjaan wajib diisi' });
  const ts = now();
  const row = await db.get(
    `INSERT INTO tasks (user_id, title, description, category, priority, status, deadline, requester, location, project_id,
      created_at, updated_at, completed_at, deadline_flags) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,0) RETURNING *`,
    [req.user.id, t.title, t.description, t.category, t.priority, t.status, t.deadline, t.requester, t.location,
      await ownedProject(req.user.id, t.project_id), ts, t.status === 'selesai' ? ts : null]
  );
  res.json(row);
}));

app.put('/api/tasks/:id', h(async (req, res) => {
  const ex = await db.get('SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!ex) return res.status(404).json({ error: 'Pekerjaan tidak ditemukan' });
  const t = taskInput(req.body, ex);
  if (!t.title) return res.status(400).json({ error: 'Judul pekerjaan wajib diisi' });
  let completed = ex.completed_at;
  if (t.status === 'selesai' && ex.status !== 'selesai') completed = now();
  if (t.status !== 'selesai') completed = null;
  const flags = t.deadline !== ex.deadline ? 0 : ex.deadline_flags;
  const row = await db.get(
    `UPDATE tasks SET title=$1, description=$2, category=$3, priority=$4, status=$5, deadline=$6, requester=$7, location=$8,
      project_id=$9, updated_at=$10, completed_at=$11, deadline_flags=$12 WHERE id=$13 RETURNING *`,
    [t.title, t.description, t.category, t.priority, t.status, t.deadline, t.requester, t.location,
      await ownedProject(req.user.id, t.project_id), now(), completed, flags, ex.id]
  );
  res.json(row);
}));

app.delete('/api/tasks/:id', h(async (req, res) => {
  await db.run('DELETE FROM reminders WHERE task_id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  const r = await db.run('DELETE FROM tasks WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  res.json({ ok: r.changes > 0 });
}));

app.get('/api/tasks/export.csv', h(async (req, res) => {
  const rows = await db.all('SELECT * FROM tasks WHERE user_id = $1 ORDER BY created_at DESC', [req.user.id]);
  const cols = ['id', 'title', 'category', 'priority', 'status', 'requester', 'location', 'deadline', 'created_at', 'completed_at', 'description'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pekerjaan-itdesk.csv"');
  res.send('\uFEFF' + csv);
}));

// ---------- stats ----------
app.get('/api/stats', h(async (req, res) => {
  const uid = req.user.id;
  const n = now();
  const tz = Number(req.query.tz) || 0; // getTimezoneOffset() browser, dalam menit
  // awal hari menurut zona waktu pengguna
  const localNow = new Date(Date.now() - tz * 6e4);
  const today = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate()) + tz * 6e4);
  const weekAgo = new Date(today.getTime() - 6 * 864e5).toISOString();
  const twoWeeksAgo = new Date(today.getTime() - 13 * 864e5).toISOString();
  const monthStart = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), 1) + tz * 6e4).toISOString();
  const todayISO = today.toISOString();

  const c = await db.get(
    `SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'selesai')::int AS selesai,
      COUNT(*) FILTER (WHERE status NOT IN ('selesai','batal'))::int AS aktif,
      COUNT(*) FILTER (WHERE status IN ('todo','proses','pending'))::int AS pending,
      COUNT(*) FILTER (WHERE status NOT IN ('selesai','batal') AND deadline IS NOT NULL AND deadline < $2)::int AS terlambat,
      COUNT(*) FILTER (WHERE completed_at >= $3)::int AS selesai_hari_ini,
      COUNT(*) FILTER (WHERE completed_at >= $4)::int AS selesai_minggu_ini,
      COUNT(*) FILTER (WHERE completed_at >= $5 AND completed_at < $4)::int AS selesai_minggu_lalu,
      COUNT(*) FILTER (WHERE completed_at >= $6)::int AS selesai_bulan_ini,
      COUNT(*) FILTER (WHERE created_at >= $4)::int AS dibuat_minggu_ini,
      AVG(EXTRACT(EPOCH FROM (completed_at::timestamptz - created_at::timestamptz)) / 3600)
        FILTER (WHERE completed_at IS NOT NULL) AS avg_h
     FROM tasks WHERE user_id = $1`,
    [uid, n, todayISO, weekAgo, twoWeeksAgo, monthStart]
  );
  const extra = await db.get(
    `SELECT (SELECT COUNT(*) FROM projects WHERE user_id = $1)::int AS proyek,
            (SELECT COUNT(*) FROM project_files WHERE user_id = $1)::int AS file,
            (SELECT COUNT(*) FROM reminders WHERE user_id = $1 AND done = 0)::int AS pengingat_aktif`,
    [uid]
  );
  const avg = c.avg_h == null ? null : Math.round(Number(c.avg_h) * 10) / 10;
  delete c.avg_h;
  const stats = { ...c, ...extra, rata_jam_selesai: avg };

  // penyelesaian per hari, 30 hari terakhir
  const days = 30;
  const since = new Date(today.getTime() - (days - 1) * 864e5).toISOString();
  const doneRows = await db.all('SELECT completed_at FROM tasks WHERE user_id = $1 AND completed_at >= $2', [uid, since]);
  const series = [];
  for (let i = days - 1; i >= 0; i--) series.push({ date: new Date(localNow.getTime() - i * 864e5).toISOString().slice(0, 10), count: 0 });
  const idx = Object.fromEntries(series.map((s, i) => [s.date, i]));
  for (const r of doneRows) {
    const key = new Date(Date.parse(r.completed_at) - tz * 6e4).toISOString().slice(0, 10);
    if (key in idx) series[idx[key]].count++;
  }
  stats.series = series;
  stats.by_category = await db.all(
    `SELECT category, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'selesai')::int AS selesai
     FROM tasks WHERE user_id = $1 GROUP BY category ORDER BY total DESC`,
    [uid]
  );
  stats.deadline_terdekat = await db.all(
    `SELECT id, title, category, priority, status, deadline, requester, location FROM tasks
     WHERE user_id = $1 AND status NOT IN ('selesai','batal') AND deadline IS NOT NULL ORDER BY deadline ASC LIMIT 6`,
    [uid]
  );
  res.json(stats);
}));

// ---------- reminders ----------
app.get('/api/reminders', h(async (req, res) => {
  res.json(
    await db.all(
      `SELECT r.*, t.title AS task_title FROM reminders r LEFT JOIN tasks t ON t.id = r.task_id
       WHERE r.user_id = $1 ORDER BY r.done ASC, r.remind_at ASC`,
      [req.user.id]
    )
  );
}));

async function validTask(userId, tid) {
  return tid && (await db.get('SELECT 1 FROM tasks WHERE id = $1 AND user_id = $2', [tid, userId])) ? tid : null;
}

app.post('/api/reminders', h(async (req, res) => {
  const title = str(req.body.title, 200);
  const remind_at = toISO(req.body.remind_at);
  if (!title || !remind_at) return res.status(400).json({ error: 'Judul dan waktu pengingat wajib diisi' });
  const row = await db.get(
    'INSERT INTO reminders (user_id, task_id, title, note, remind_at, repeat, done, created_at) VALUES ($1,$2,$3,$4,$5,$6,0,$7) RETURNING *',
    [req.user.id, await validTask(req.user.id, id(req.body.task_id)), title, str(req.body.note, 1000), remind_at,
      pick(req.body.repeat, REPEAT, 'none'), now()]
  );
  res.json(row);
}));

app.put('/api/reminders/:id', h(async (req, res) => {
  const ex = await db.get('SELECT * FROM reminders WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!ex) return res.status(404).json({ error: 'Pengingat tidak ditemukan' });
  const b = req.body;
  const remind_at = b.remind_at !== undefined ? toISO(b.remind_at) : ex.remind_at;
  if (!remind_at) return res.status(400).json({ error: 'Waktu pengingat tidak valid' });
  const tid = b.task_id !== undefined ? id(b.task_id) : ex.task_id;
  const row = await db.get(
    'UPDATE reminders SET title=$1, note=$2, remind_at=$3, repeat=$4, done=$5, task_id=$6 WHERE id=$7 RETURNING *',
    [str(b.title ?? ex.title, 200) || ex.title, str(b.note ?? ex.note, 1000), remind_at, pick(b.repeat ?? ex.repeat, REPEAT, 'none'),
      b.done !== undefined ? (b.done ? 1 : 0) : remind_at !== ex.remind_at ? 0 : ex.done,
      await validTask(req.user.id, tid), ex.id]
  );
  res.json(row);
}));

app.delete('/api/reminders/:id', h(async (req, res) => {
  const r = await db.run('DELETE FROM reminders WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  res.json({ ok: r.changes > 0 });
}));

// ---------- notifications ----------
let lastTick = 0;
app.get('/api/notifications', h(async (req, res) => {
  // Di Vercel tidak ada proses yang berjalan terus: penjadwal dijalankan saat aplikasi melakukan polling.
  if (Date.now() - lastTick > 15000) {
    lastTick = Date.now();
    await runScheduler().catch((e) => console.error('Scheduler error:', e));
  }
  const after = Number(req.query.after) || 0;
  const list = await db.all('SELECT * FROM notifications WHERE user_id = $1 AND id > $2 ORDER BY id DESC LIMIT 100', [
    req.user.id, Math.min(after, 2147483647),
  ]);
  const { c } = await db.get('SELECT COUNT(*)::int AS c FROM notifications WHERE user_id = $1 AND is_read = 0', [req.user.id]);
  res.json({ unread: c, items: list });
}));

app.post('/api/notifications/read', h(async (req, res) => {
  if (req.body.id) await db.run('UPDATE notifications SET is_read = 1 WHERE id = $1 AND user_id = $2', [id(req.body.id), req.user.id]);
  else await db.run('UPDATE notifications SET is_read = 1 WHERE user_id = $1', [req.user.id]);
  res.json({ ok: true });
}));

app.delete('/api/notifications', h(async (req, res) => {
  await db.run('DELETE FROM notifications WHERE user_id = $1 AND is_read = 1', [req.user.id]);
  res.json({ ok: true });
}));

// ---------- projects (inventaris folder website) ----------
function projectInput(b, ex = {}) {
  return {
    name: str(b.name ?? ex.name, 200),
    client: str(b.client ?? ex.client, 200),
    url: str(b.url ?? ex.url, 500),
    folder_path: str(b.folder_path ?? ex.folder_path, 500),
    repo_url: str(b.repo_url ?? ex.repo_url, 500),
    tech_stack: str(b.tech_stack ?? ex.tech_stack, 300),
    hosting: str(b.hosting ?? ex.hosting, 300),
    status: pick(b.status ?? ex.status, PROJECT_STATUS, 'aktif'),
    notes: str(b.notes ?? ex.notes, 20000),
  };
}

app.get('/api/projects', h(async (req, res) => {
  const q = req.query.q ? `%${req.query.q}%` : null;
  res.json(
    await db.all(
      `SELECT p.*, (SELECT COUNT(*) FROM project_files f WHERE f.project_id = p.id)::int AS file_count,
        (SELECT COALESCE(SUM(size),0) FROM project_files f WHERE f.project_id = p.id) AS total_size,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status NOT IN ('selesai','batal'))::int AS open_tasks
       FROM projects p WHERE p.user_id = $1
       ${q ? 'AND (p.name ILIKE $2 OR p.client ILIKE $2 OR p.folder_path ILIKE $2 OR p.tech_stack ILIKE $2)' : ''}
       ORDER BY p.updated_at DESC`,
      q ? [req.user.id, q] : [req.user.id]
    )
  );
}));

app.get('/api/projects/:id', h(async (req, res) => {
  const p = await db.get('SELECT * FROM projects WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!p) return res.status(404).json({ error: 'Proyek tidak ditemukan' });
  p.files = await db.all('SELECT id, original_name, size, mime, note, created_at FROM project_files WHERE project_id = $1 ORDER BY created_at DESC', [p.id]);
  p.tasks = await db.all('SELECT id, title, status, deadline, priority FROM tasks WHERE project_id = $1 ORDER BY created_at DESC', [p.id]);
  res.json(p);
}));

app.post('/api/projects', h(async (req, res) => {
  const p = projectInput(req.body);
  if (!p.name) return res.status(400).json({ error: 'Nama website/proyek wajib diisi' });
  const ts = now();
  res.json(
    await db.get(
      `INSERT INTO projects (user_id, name, client, url, folder_path, repo_url, tech_stack, hosting, status, notes, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING *`,
      [req.user.id, p.name, p.client, p.url, p.folder_path, p.repo_url, p.tech_stack, p.hosting, p.status, p.notes, ts]
    )
  );
}));

app.put('/api/projects/:id', h(async (req, res) => {
  const ex = await db.get('SELECT * FROM projects WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!ex) return res.status(404).json({ error: 'Proyek tidak ditemukan' });
  const p = projectInput(req.body, ex);
  if (!p.name) return res.status(400).json({ error: 'Nama website/proyek wajib diisi' });
  res.json(
    await db.get(
      `UPDATE projects SET name=$1, client=$2, url=$3, folder_path=$4, repo_url=$5, tech_stack=$6, hosting=$7, status=$8, notes=$9,
        updated_at=$10 WHERE id=$11 RETURNING *`,
      [p.name, p.client, p.url, p.folder_path, p.repo_url, p.tech_stack, p.hosting, p.status, p.notes, now(), ex.id]
    )
  );
}));

async function deleteBlobs(urls) {
  if (!urls.length || !process.env.BLOB_READ_WRITE_TOKEN) return;
  await blobDel(urls).catch((e) => console.error('Blob delete error:', e.message));
}

app.delete('/api/projects/:id', h(async (req, res) => {
  const p = await db.get('SELECT id FROM projects WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!p) return res.status(404).json({ error: 'Proyek tidak ditemukan' });
  const files = await db.all('SELECT blob_url FROM project_files WHERE project_id = $1', [p.id]);
  await db.run('UPDATE tasks SET project_id = NULL WHERE project_id = $1', [p.id]);
  await db.run('DELETE FROM projects WHERE id = $1', [p.id]); // project_files ikut terhapus (CASCADE)
  await deleteBlobs(files.map((f) => f.blob_url));
  res.json({ ok: true });
}));

// Catat file yang sudah diupload langsung dari browser ke Vercel Blob
const isBlobUrl = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && x.hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
};
app.post('/api/projects/:id/files', h(async (req, res) => {
  const p = await db.get('SELECT id FROM projects WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!p) return res.status(404).json({ error: 'Proyek tidak ditemukan' });
  const files = Array.isArray(req.body.files) ? req.body.files.slice(0, 20) : [];
  const ts = now();
  let count = 0;
  for (const f of files) {
    if (!isBlobUrl(f.url)) continue;
    await db.run(
      'INSERT INTO project_files (project_id, user_id, original_name, blob_url, size, mime, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [p.id, req.user.id, str(f.name, 255) || 'file', f.url, Number(f.size) || 0, str(f.mime, 100), str(req.body.note, 500), ts]
    );
    count++;
  }
  await db.run('UPDATE projects SET updated_at = $1 WHERE id = $2', [ts, p.id]);
  res.json({ ok: true, count });
}));

app.get('/api/files/:id', h(async (req, res) => {
  const f = await db.get('SELECT * FROM project_files WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!f) return res.status(404).json({ error: 'File tidak ditemukan' });
  res.redirect(f.blob_url + (f.blob_url.includes('?') ? '&' : '?') + 'download=1');
}));

app.delete('/api/files/:id', h(async (req, res) => {
  const f = await db.get('SELECT * FROM project_files WHERE id = $1 AND user_id = $2', [id(req.params.id), req.user.id]);
  if (!f) return res.status(404).json({ error: 'File tidak ditemukan' });
  await db.run('DELETE FROM project_files WHERE id = $1', [f.id]);
  await deleteBlobs([f.blob_url]);
  res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Terjadi kesalahan di server' });
});

// ---------- scheduler: pengingat & deadline ----------
// Aman dijalankan bersamaan dari beberapa instance: setiap update bersyarat, notifikasi hanya dibuat jika update berhasil.
function nextOccurrence(iso, repeat) {
  const d = new Date(iso);
  const t = Date.now();
  while (d.getTime() <= t) {
    if (repeat === 'daily') d.setUTCDate(d.getUTCDate() + 1);
    else if (repeat === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return d.toISOString();
}

async function runScheduler() {
  const n = now();
  for (const r of await db.all('SELECT * FROM reminders WHERE done = 0 AND remind_at <= $1 LIMIT 200', [n])) {
    const claim =
      r.repeat === 'none'
        ? await db.run('UPDATE reminders SET done = 1 WHERE id = $1 AND done = 0 AND remind_at = $2', [r.id, r.remind_at])
        : await db.run('UPDATE reminders SET remind_at = $1 WHERE id = $2 AND done = 0 AND remind_at = $3', [nextOccurrence(r.remind_at, r.repeat), r.id, r.remind_at]);
    if (claim.changes) await notify(r.user_id, `⏰ ${r.title}`, r.note || 'Pengingat yang kamu atur sudah tiba.', 'reminder', r.task_id ? '#/tasks' : '#/reminders');
  }
  const soon = new Date(Date.now() + 24 * 36e5).toISOString();
  const open = await db.all(
    `SELECT * FROM tasks WHERE status NOT IN ('selesai','batal') AND deadline IS NOT NULL AND deadline <= $1
     AND deadline_flags < 3 LIMIT 500`,
    [soon]
  );
  for (const t of open) {
    const late = t.deadline <= n;
    if (late && t.deadline_flags & 2) continue;
    if (!late && t.deadline_flags & 1) continue;
    const flags = late ? t.deadline_flags | 3 : t.deadline_flags | 1;
    const claim = await db.run('UPDATE tasks SET deadline_flags = $1 WHERE id = $2 AND deadline_flags = $3', [flags, t.id, t.deadline_flags]);
    if (!claim.changes) continue;
    if (late) await notify(t.user_id, `🔴 Lewat deadline: ${t.title}`, 'Pekerjaan ini sudah melewati deadline dan belum selesai.', 'overdue', '#/tasks?status=terlambat');
    else await notify(t.user_id, `🟡 Deadline < 24 jam: ${t.title}`, `Deadline: ${new Date(t.deadline).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`, 'deadline', '#/tasks');
  }
  await db.run('DELETE FROM sessions WHERE expires_at < $1', [n]);
}

module.exports = app;

// Jalankan sebagai server biasa saat dipanggil langsung (lokal / VPS)
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  setInterval(() => runScheduler().catch((e) => console.error('Scheduler error:', e)), 30_000);
  app.listen(PORT, () => console.log(`ITDesk berjalan di http://localhost:${PORT}`));
}
