/* ITDesk — frontend (vanilla JS, tanpa build step) */
'use strict';

// ================= util =================
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name, cls = 'i') => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;
const view = () => $('#view');

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch('/api' + path, init);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/auth')) {
    showAuth();
    throw new Error(data.error || 'Belum login');
  }
  if (!res.ok) throw new Error(data.error || `Gagal (${res.status})`);
  return data;
}

const fmtDate = (iso, withTime = true) =>
  iso
    ? new Date(iso).toLocaleString('id-ID', {
        day: '2-digit', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
      })
    : '—';
const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
function relTime(iso) {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 6e4), h = Math.round(abs / 36e5), d = Math.round(abs / 864e5);
  const s = m < 1 ? 'kurang dari 1 menit' : m < 60 ? `${m} menit` : h < 24 ? `${h} jam` : `${d} hari`;
  return diff >= 0 ? `${s} lagi` : `${s} lalu`;
}
const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);

function toast(title, body = '', kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<b>${esc(title)}</b>${body ? `<p>${esc(body)}</p>` : ''}`;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

function modal(title, bodyHtml, { submitText = 'Simpan', onSubmit, danger = false, wide = false } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<form class="modal" ${wide ? 'style="max-width:760px"' : ''}>
      <h3>${esc(title)}</h3>${bodyHtml}
      <div class="foot"><button type="button" class="btn ghost" data-close>Batal</button>
      <button class="btn ${danger ? 'danger' : ''}" type="submit">${esc(submitText)}</button></div></form>`;
  const close = () => bg.remove();
  bg.addEventListener('mousedown', (e) => e.target === bg && close());
  $('[data-close]', bg).onclick = close;
  $('form', bg).onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', bg);
    btn.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(e.target).entries());
      if ((await onSubmit?.(data, e.target)) !== false) close();
    } catch (err) {
      toast('Gagal', err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };
  document.body.appendChild(bg);
  $('input,textarea,select', bg)?.focus();
  return bg;
}
const confirmBox = (title, msg, yes = 'Hapus') =>
  new Promise((resolve) => {
    const bg = modal(title, `<p class="muted" style="margin:0 0 16px">${esc(msg)}</p>`, {
      submitText: yes, danger: true, onSubmit: () => resolve(true),
    });
    $('[data-close]', bg).addEventListener('click', () => resolve(false));
  });
const options = (list, sel, labels = {}) =>
  list.map((v) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(labels[v] || v)}</option>`).join('');

// ================= state =================
const S = { me: null, meta: null, lastNotifId: 0, unread: 0, pollTimer: null };
const STATUS_LABEL = { todo: 'To-Do', proses: 'Diproses', pending: 'Ditunda', selesai: 'Selesai', batal: 'Dibatalkan' };
const PRIO_LABEL = { rendah: 'Rendah', sedang: 'Sedang', tinggi: 'Tinggi', kritis: 'Kritis' };
const REPEAT_LABEL = { none: 'Sekali', daily: 'Setiap hari', weekly: 'Setiap minggu', monthly: 'Setiap bulan' };
const PROJ_LABEL = { aktif: 'Aktif', maintenance: 'Maintenance', arsip: 'Arsip' };
const isLate = (t) => t.deadline && !['selesai', 'batal'].includes(t.status) && new Date(t.deadline) < new Date();
const isSoon = (t) => t.deadline && !['selesai', 'batal'].includes(t.status) && !isLate(t) && new Date(t.deadline) - Date.now() < 864e5;
const statusLabel = (t) =>
  isLate(t) ? `<span class="label terlambat">Terlambat</span>` : `<span class="label ${t.status}">${STATUS_LABEL[t.status]}</span>`;
const deadlineCell = (t) =>
  t.deadline
    ? `<div class="${isLate(t) ? 'dl-late' : isSoon(t) ? 'dl-soon' : ''}">${fmtDate(t.deadline)}</div>
       ${!['selesai', 'batal'].includes(t.status) ? `<div class="sub ${isLate(t) ? 'dl-late' : ''}">${relTime(t.deadline)}</div>` : ''}`
    : '<span class="muted">—</span>';

// ================= auth =================
let authMode = 'login';
function showAuth() {
  stopPolling();
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
}
function setAuthMode(mode) {
  authMode = mode;
  const reg = mode === 'register';
  $('#authTitle').textContent = reg ? 'Buat Akun' : 'Masuk ke Akun';
  $('#authLead').textContent = reg ? 'Daftar untuk mulai mencatat pekerjaan IT Support kamu' : 'Silakan masukkan email dan password untuk melanjutkan';
  $('#authBtn').textContent = reg ? 'Daftar' : 'Masuk';
  $('#nameField').classList.toggle('hidden', !reg);
  $('#nameField input').required = reg;
  $('#authSwitchText').textContent = reg ? 'Sudah punya akun?' : 'Belum punya akun?';
  $('#authSwitch').textContent = reg ? 'Masuk' : 'Daftar sekarang';
  $('#authErr').classList.add('hidden');
}
$('#authSwitch').onclick = (e) => { e.preventDefault(); setAuthMode(authMode === 'login' ? 'register' : 'login'); };
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  try {
    await api(`/auth/${authMode === 'login' ? 'login' : 'register'}`, { method: 'POST', body: data });
    e.target.reset();
    await boot();
  } catch (err) {
    $('#authErr').textContent = err.message;
    $('#authErr').classList.remove('hidden');
  }
};
async function logout() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  location.hash = '#/dashboard';
  showAuth();
}

// ================= shell =================
const NAV = {
  main: [
    ['dashboard', 'Dashboard', 'dashboard'],
    ['tasks', 'Pekerjaan', 'task'],
    ['calendar', 'Kalender', 'calendar'],
    ['reminders', 'Pengingat', 'alarm'],
    ['notifications', 'Notifikasi', 'bell'],
  ],
  inv: [['projects', 'Website & Folder', 'folder']],
};
function renderNav() {
  const item = ([r, label, ic]) =>
    `<a class="nav-item" href="#/${r}" data-route="${r}">${icon(ic)}<span>${label}</span>${r === 'notifications' ? '<span class="count hidden" id="navNotifCount"></span>' : ''}</a>`;
  $('#navMain').innerHTML = NAV.main.map(item).join('');
  $('#navInv').innerHTML = NAV.inv.map(item).join('');
  $('#navBottom').innerHTML =
    item(['settings', 'Pengaturan', 'settings']) +
    `<button class="nav-item" id="logoutBtn">${icon('logout')}<span>Keluar</span></button>`;
  $('#logoutBtn').onclick = logout;
}
function setActiveNav(route) {
  $$('.nav-item[data-route]').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
}
$('#menuBtn').onclick = () => document.body.classList.toggle('nav-open');
$('#overlay').onclick = () => document.body.classList.remove('nav-open');
$('#logoutBtn2').onclick = logout;
$('#globalSearch').onsubmit = (e) => {
  e.preventDefault();
  const q = $('#globalSearchInput').value.trim();
  location.hash = `#/tasks${q ? `?q=${encodeURIComponent(q)}` : ''}`;
};
$('#bellBtn').onclick = (e) => {
  e.stopPropagation();
  $('#profileDrop').classList.add('hidden');
  const d = $('#notifDrop');
  d.classList.toggle('hidden');
  if (!d.classList.contains('hidden')) loadNotifDropdown();
};
$('#profileBtn').onclick = (e) => {
  if (e.target.closest('.dropdown')) return;
  e.stopPropagation();
  $('#notifDrop').classList.add('hidden');
  $('#profileDrop').classList.toggle('hidden');
};
document.addEventListener('click', (e) => {
  if (!e.target.closest('.dropdown')) $$('.dropdown').forEach((d) => d.classList.add('hidden'));
});
$('#readAllBtn').onclick = async (e) => {
  e.stopPropagation();
  await api('/notifications/read', { method: 'POST', body: {} });
  setUnread(0);
  loadNotifDropdown();
};

function paintUser() {
  $('#userName').textContent = S.me.name;
  $('#userRole').textContent = S.me.role_title || 'IT Support';
  $('#avatar').textContent = S.me.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
}

// ================= notifikasi (polling + browser) =================
const NOTIF_ICON = { reminder: 'alarm', deadline: 'warn', overdue: 'warn', info: 'info' };
const notifRow = (n) => `<div class="notif ${n.is_read ? '' : 'unread'}" data-id="${n.id}" data-link="${esc(n.link)}">
    <div class="ic ${esc(n.type)}">${icon(NOTIF_ICON[n.type] || 'info')}</div>
    <div style="flex:1;min-width:0"><b>${esc(n.title)}</b><p>${esc(n.body)}</p><time>${relTime(n.created_at)}</time></div></div>`;
function bindNotifRows(root) {
  $$('.notif', root).forEach((el) =>
    el.addEventListener('click', async () => {
      await api('/notifications/read', { method: 'POST', body: { id: Number(el.dataset.id) } }).catch(() => {});
      el.classList.remove('unread');
      refreshUnread();
      $('#notifDrop').classList.add('hidden');
      if (el.dataset.link) location.hash = el.dataset.link;
    })
  );
}
async function loadNotifDropdown() {
  const { items, unread } = await api('/notifications');
  setUnread(unread);
  $('#notifList').innerHTML = items.length
    ? items.slice(0, 8).map(notifRow).join('')
    : `<div class="empty">${icon('inbox')}<div>Belum ada notifikasi</div></div>`;
  bindNotifRows($('#notifList'));
}
function setUnread(n) {
  S.unread = n;
  const show = n > 0, txt = n > 99 ? '99+' : String(n);
  $('#bellCount').textContent = txt;
  $('#bellCount').classList.toggle('hidden', !show);
  const nc = $('#navNotifCount');
  if (nc) { nc.textContent = txt; nc.classList.toggle('hidden', !show); }
  document.title = (show ? `(${txt}) ` : '') + 'ITDesk — Pencatat Pekerjaan IT Support';
}
async function refreshUnread() {
  const { unread } = await api('/notifications?after=' + 1e12).catch(() => ({ unread: S.unread }));
  setUnread(unread);
}

const lastKey = () => `itdesk:lastNotif:${S.me.id}`;
async function pollNotifications(first = false) {
  try {
    const stored = Number(localStorage.getItem(lastKey()) || 0);
    const { items, unread } = await api(`/notifications?after=${stored}`);
    setUnread(unread);
    if (items.length) {
      localStorage.setItem(lastKey(), String(items[0].id));
      // saat pertama dibuka, hanya munculkan yang belum dibaca (maks 3) agar tidak membanjiri
      const fresh = items.filter((n) => !n.is_read).slice(0, first ? 3 : 10).reverse();
      if (stored || !first) fresh.forEach(fireNotification);
      if (!$('#notifDrop').classList.contains('hidden')) loadNotifDropdown();
      if (currentRoute() === 'notifications') route();
    }
  } catch { /* offline / sesi habis */ }
}
function startPolling() {
  stopPolling();
  pollNotifications(true);
  S.pollTimer = setInterval(pollNotifications, 20000);
}
function stopPolling() { clearInterval(S.pollTimer); }

let audioCtx;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.2, audioCtx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.5);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.5);
  } catch { /* audio diblokir */ }
}
async function fireNotification(n) {
  toast(n.title, n.body, n.type === 'overdue' ? 'err' : '');
  if (localStorage.getItem('itdesk:sound') !== 'off') beep();
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body: n.body, tag: 'itdesk-' + n.id, data: { link: n.link }, icon: '/assets/bell.svg', requireInteraction: n.type !== 'info' };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return reg.showNotification(n.title, opts);
  } catch { /* fallback */ }
  try {
    const x = new Notification(n.title, opts);
    x.onclick = () => { window.focus(); if (n.link) location.hash = n.link; };
  } catch { /* tidak didukung */ }
}
async function askPermission() {
  if (!('Notification' in window)) return toast('Browser tidak mendukung notifikasi', '', 'err');
  const p = await Notification.requestPermission();
  if (p === 'granted') toast('Notifikasi aktif ✅', 'Kamu akan menerima pengingat di desktop/HP.', 'ok');
  else toast('Notifikasi ditolak', 'Izinkan notifikasi lewat ikon gembok di address bar browser.', 'err');
  route();
}
function permBanner() {
  if (!('Notification' in window) || Notification.permission === 'granted') return '';
  return `<div class="perm-banner">${icon('bell')}<div class="grow">Aktifkan notifikasi browser agar pengingat & deadline muncul walau tab sedang tidak dibuka di depan.</div>
    <button class="btn sm" data-perm>Aktifkan Notifikasi</button></div>`;
}
function bindPerm(root = view()) { $$('[data-perm]', root).forEach((b) => (b.onclick = askPermission)); }
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.link) location.hash = e.data.link; });
}

// ================= router =================
const parseHash = () => {
  const [p, qs] = (location.hash.slice(2) || 'dashboard').split('?');
  return { parts: p.split('/'), q: new URLSearchParams(qs || '') };
};
const currentRoute = () => parseHash().parts[0];
const ROUTES = {
  dashboard: pageDashboard, tasks: pageTasks, calendar: pageCalendar, reminders: pageReminders,
  notifications: pageNotifications, projects: pageProjects, settings: pageSettings,
};
async function route() {
  if (!S.me) return;
  const { parts, q } = parseHash();
  const fn = ROUTES[parts[0]] || pageDashboard;
  setActiveNav(ROUTES[parts[0]] ? parts[0] : 'dashboard');
  document.body.classList.remove('nav-open');
  if (S.routedHash !== location.hash) $$('.modal-bg').forEach((m) => m.remove());
  S.routedHash = location.hash;
  try {
    await fn(parts, q);
  } catch (err) {
    view().innerHTML = `<div class="card empty">${icon('warn')}<div>${esc(err.message)}</div></div>`;
  }
}
window.addEventListener('hashchange', route);

// ================= Dashboard =================
async function pageDashboard() {
  const s = await api(`/stats?tz=${new Date().getTimezoneOffset()}`);
  const rate = s.total ? Math.round((s.selesai / s.total) * 100) : 0;
  const wk = s.selesai_minggu_ini, lw = s.selesai_minggu_lalu;
  const wkPct = lw ? Math.round(((wk - lw) / lw) * 100) : wk ? 100 : 0;
  const trend = (up, val, txt) =>
    `<div class="trend"><img src="assets/trend-${up ? 'up' : 'down'}.svg" alt=""><span><span class="${up ? 'up' : 'down'}">${val}</span> ${txt}</span></div>`;
  const stat = (label, value, img, trendHtml, link) =>
    `<div class="stat" data-go="${link}"><div class="top"><div><div class="stat-label">${label}</div><div class="value">${value}</div></div>
      <img src="assets/${img}.svg" alt=""></div>${trendHtml}</div>`;

  view().innerHTML = `
    <div class="page-head"><h1>Dashboard</h1><a class="btn" href="#/tasks?new=1">${icon('plus')}Pekerjaan Baru</a></div>
    ${permBanner()}
    <div class="stats">
      ${stat('Pekerjaan Aktif', s.aktif, 'icon-users', trend(true, s.dibuat_minggu_ini, 'masuk minggu ini'), '#/tasks?status=aktif')}
      ${stat('Total Pekerjaan', s.total, 'icon-box', trend(rate >= 50, rate + '%', 'sudah selesai'), '#/tasks')}
      ${stat('Selesai', s.selesai, 'icon-chart', trend(wkPct >= 0, Math.abs(wkPct) + '%', `${wkPct >= 0 ? 'naik' : 'turun'} dari minggu lalu`), '#/tasks?status=selesai')}
      ${stat('Lewat Deadline', s.terlambat, 'icon-pending', s.terlambat ? trend(false, s.terlambat, 'perlu segera ditangani') : trend(true, '0', 'semua on-time'), '#/tasks?status=terlambat')}
    </div>

    <div class="card">
      <div class="card-head"><h2>Pekerjaan Selesai per Hari</h2>
        <select class="select" id="chartRange"><option value="7">7 hari</option><option value="14">14 hari</option><option value="30" selected>30 hari</option></select></div>
      <div class="chart" id="chart"></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h2>Deadline Terdekat</h2><a class="btn ghost sm" href="#/tasks?status=aktif">Lihat semua</a></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>Pekerjaan</th><th>Kategori</th><th>Deadline</th><th>Status</th></tr></thead>
        <tbody>${
          s.deadline_terdekat.length
            ? s.deadline_terdekat.map((t) => `<tr><td><div class="title">${esc(t.title)}</div><div class="sub">${esc([t.requester, t.location].filter(Boolean).join(' · '))}</div></td>
               <td>${esc(t.category)}</td><td>${deadlineCell(t)}</td><td>${isLate(t) ? '<span class="pill red">Terlambat</span>' : isSoon(t) ? '<span class="pill yellow">Segera</span>' : '<span class="pill green">On Track</span>'}</td></tr>`).join('')
            : `<tr><td colspan="4" class="empty">Tidak ada pekerjaan dengan deadline aktif 🎉</td></tr>`
        }</tbody></table></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>Ringkasan</h2></div>
        <dl class="kv" style="grid-template-columns:1fr auto;margin-bottom:24px">
          <dt>Selesai hari ini</dt><dd>${s.selesai_hari_ini}</dd>
          <dt>Selesai bulan ini</dt><dd>${s.selesai_bulan_ini}</dd>
          <dt>Rata-rata waktu selesai</dt><dd>${s.rata_jam_selesai == null ? '—' : s.rata_jam_selesai < 24 ? s.rata_jam_selesai + ' jam' : (s.rata_jam_selesai / 24).toFixed(1) + ' hari'}</dd>
          <dt>Pengingat aktif</dt><dd>${s.pengingat_aktif}</dd>
          <dt>Website diinventaris</dt><dd>${s.proyek} <span class="muted">(${s.file} file)</span></dd>
        </dl>
        <h3 style="margin:0 0 16px;font-size:16px">Per Kategori</h3>
        ${
          s.by_category.length
            ? s.by_category.map((c) => `<div class="cat-row"><div class="nm">${esc(c.category)}</div><div class="bar"><i style="width:${Math.round((c.selesai / c.total) * 100)}%"></i></div><div class="v">${c.selesai}/${c.total}</div></div>`).join('')
            : '<p class="muted">Belum ada data.</p>'
        }
      </div>
    </div>`;
  bindPerm();
  $$('[data-go]').forEach((el) => (el.onclick = () => (location.hash = el.dataset.go)));
  const draw = () => drawChart($('#chart'), s.series.slice(-Number($('#chartRange').value)));
  $('#chartRange').onchange = draw;
  draw();
  window.onresize = () => $('#chart') && draw();
}

function drawChart(el, series) {
  const W = el.clientWidth || 800, H = 300, L = 48, R = 12, T = 24, B = 34;
  const max = Math.max(4, ...series.map((s) => s.count));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const x = (i) => L + (series.length === 1 ? 0 : (i * (W - L - R)) / (series.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const pts = series.map((s, i) => [x(i), y(s.count)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const area = `${line}L${x(series.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const grid = [0, 1, 2, 3, 4].map((k) => `<line x1="${L}" x2="${W - R}" y1="${y(k * step)}" y2="${y(k * step)}" stroke="#eaeaea"/>
      <text class="axis" x="0" y="${y(k * step) + 4}">${k * step}</text>`).join('');
  const every = Math.ceil(series.length / 10);
  const xl = series.map((s, i) => (i % every === 0 || i === series.length - 1)
    ? `<text class="axis" text-anchor="middle" x="${x(i)}" y="${H - 8}">${new Date(s.date + 'T00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })}</text>` : '').join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <defs><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#4880ff" stop-opacity=".22"/><stop offset="1" stop-color="#4880ff" stop-opacity="0"/></linearGradient></defs>
      ${grid}${xl}<path d="${area}" fill="url(#g)"/><path d="${line}" fill="none" stroke="#4880ff" stroke-width="1.6" stroke-linejoin="round"/>
      ${pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="#4880ff"/>`).join('')}
      <line id="hl" x1="0" x2="0" y1="${T}" y2="${y(0)}" stroke="#4880ff" stroke-dasharray="3 3" opacity="0"/>
    </svg><div class="tip" id="tip"></div>`;
  const tip = $('#tip', el), hl = $('#hl', el);
  const show = (i) => {
    const [px, py] = pts[i];
    tip.style.left = px + 'px'; tip.style.top = py + 'px';
    tip.textContent = `${series[i].count} selesai · ${new Date(series[i].date + 'T00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })}`;
    hl.setAttribute('x1', px); hl.setAttribute('x2', px); hl.setAttribute('opacity', 1);
  };
  let maxI = 0;
  series.forEach((s, i) => { if (s.count >= series[maxI].count) maxI = i; });
  show(maxI);
  el.onmousemove = (e) => {
    const r = el.getBoundingClientRect();
    const mx = e.clientX - r.left;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p[0] - mx) < Math.abs(pts[best][0] - mx)) best = i; });
    show(best);
  };
  el.onmouseleave = () => show(maxI);
}

// ================= Pekerjaan =================
async function taskForm(task = {}, preset = {}) {
  const t = { category: 'Lainnya', priority: 'sedang', status: 'todo', ...preset, ...task };
  const projects = await api('/projects').catch(() => []);
  const m = S.meta;
  modal(task.id ? 'Edit Pekerjaan' : 'Tambah Pekerjaan', `
    <div class="field"><label>Judul pekerjaan *</label><input name="title" required value="${esc(t.title)}" placeholder="mis. Install ulang Windows PC Admin Keuangan"></div>
    <div class="field"><label>Deskripsi / detail masalah</label><textarea name="description" placeholder="Gejala, langkah yang sudah dilakukan, solusi…">${esc(t.description)}</textarea></div>
    <div class="row">
      <div class="field"><label>Kategori</label><select name="category">${options(m.TASK_CATEGORY, t.category)}</select></div>
      <div class="field"><label>Prioritas</label><select name="priority">${options(m.TASK_PRIORITY, t.priority, PRIO_LABEL)}</select></div>
    </div>
    <div class="row">
      <div class="field"><label>Status</label><select name="status">${options(m.TASK_STATUS, t.status, STATUS_LABEL)}</select></div>
      <div class="field"><label>Deadline</label><input type="datetime-local" name="deadline" value="${toLocalInput(t.deadline)}"></div>
    </div>
    <div class="row">
      <div class="field"><label>Pemohon / user</label><input name="requester" value="${esc(t.requester)}" placeholder="mis. Bu Sari – Finance"></div>
      <div class="field"><label>Lokasi / unit</label><input name="location" value="${esc(t.location)}" placeholder="mis. Lantai 2, Ruang Server"></div>
    </div>
    <div class="row">
      <div class="field"><label>Terkait website/proyek</label><select name="project_id"><option value="">— tidak ada —</option>${projects.map((p) => `<option value="${p.id}" ${p.id === t.project_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Buat pengingat otomatis</label><select name="remind"><option value="">Tidak</option><option value="15">15 menit sebelum deadline</option><option value="60">1 jam sebelum deadline</option><option value="180">3 jam sebelum deadline</option><option value="1440">1 hari sebelum deadline</option></select></div>
    </div>`, {
    wide: true,
    onSubmit: async (d) => {
      const body = { ...d, deadline: fromLocalInput(d.deadline), project_id: d.project_id || null };
      const saved = task.id ? await api(`/tasks/${task.id}`, { method: 'PUT', body }) : await api('/tasks', { method: 'POST', body });
      if (d.remind) {
        if (!body.deadline) toast('Pengingat tidak dibuat', 'Isi deadline terlebih dahulu.', 'err');
        else {
          const at = new Date(new Date(body.deadline).getTime() - Number(d.remind) * 6e4);
          await api('/reminders', { method: 'POST', body: { title: `Deadline: ${saved.title}`, note: `Deadline ${fmtDate(body.deadline)}`, remind_at: at.toISOString(), task_id: saved.id } });
        }
      }
      toast(task.id ? 'Pekerjaan diperbarui' : 'Pekerjaan ditambahkan', saved.title, 'ok');
      route();
    },
  });
}

async function pageTasks(parts, q) {
  const status = q.get('status') || '';
  const search = q.get('q') || '';
  const cat = q.get('category') || '';
  const sort = q.get('sort') || '';
  const [tasks, s] = await Promise.all([
    api(`/tasks?${new URLSearchParams({ status, q: search, category: cat, sort })}`),
    api('/stats'),
  ]);
  const setQ = (k, v) => {
    const nq = new URLSearchParams(q);
    v ? nq.set(k, v) : nq.delete(k);
    nq.delete('new');
    location.hash = `#/tasks${nq.toString() ? '?' + nq : ''}`;
  };
  const tab = (v, label, n) => `<button class="${status === v ? 'on' : ''}" data-status="${v}">${label}<span class="n">${n}</span></button>`;
  view().innerHTML = `
    <div class="page-head"><h1>Pekerjaan</h1>
      <a class="btn ghost" href="/api/tasks/export.csv">${icon('export')}Export CSV</a>
      <button class="btn" id="addTask">${icon('plus')}Tambah Pekerjaan</button></div>
    <div class="toolbar">
      <div class="filterbar">
        ${tab('', 'Semua', s.total)}${tab('aktif', 'Aktif', s.aktif)}${tab('terlambat', 'Terlambat', s.terlambat)}${tab('selesai', 'Selesai', s.selesai)}
        <div><select id="catSel"><option value="">Semua kategori</option>${options(S.meta.TASK_CATEGORY, cat)}</select></div>
        <div><select id="sortSel"><option value="">Urut: deadline</option><option value="baru" ${sort === 'baru' ? 'selected' : ''}>Urut: terbaru</option></select></div>
      </div>
      <div class="grow"></div>
      <form id="taskSearch"><input class="input-search" placeholder="Cari judul, pemohon, lokasi…" value="${esc(search)}"></form>
    </div>
    <div class="card" style="padding:24px">
      <div class="table-wrap"><table class="tbl">
        <thead><tr><th>Pekerjaan</th><th>Kategori</th><th>Prioritas</th><th>Deadline</th><th>Status</th><th style="width:1%">Aksi</th></tr></thead>
        <tbody>${
          tasks.length
            ? tasks.map((t) => `<tr data-id="${t.id}">
                <td><div class="title">${esc(t.title)}</div><div class="sub">${esc([t.requester, t.location, t.project_name && '🌐 ' + t.project_name].filter(Boolean).join(' · ') || 'Dibuat ' + fmtDate(t.created_at, false))}</div></td>
                <td>${esc(t.category)}</td>
                <td><span class="prio ${t.priority}">${PRIO_LABEL[t.priority]}</span></td>
                <td>${t.status === 'selesai' ? `<div class="sub" style="margin:0">Selesai ${fmtDate(t.completed_at)}</div>` : deadlineCell(t)}</td>
                <td>${statusLabel(t)}</td>
                <td><div class="act">
                  <button data-a="done" title="${t.status === 'selesai' ? 'Buka lagi' : 'Tandai selesai'}">${icon(t.status === 'selesai' ? 'undo' : 'check')}</button>
                  <button data-a="remind" title="Tambah pengingat">${icon('alarm')}</button>
                  <button data-a="edit" title="Edit">${icon('edit')}</button>
                  <button data-a="del" class="del" title="Hapus">${icon('trash')}</button></div></td></tr>`).join('')
            : `<tr><td colspan="6" class="empty">${icon('task')}<div>${search || status || cat ? 'Tidak ada pekerjaan yang cocok dengan filter.' : 'Belum ada pekerjaan. Klik <b>Tambah Pekerjaan</b> untuk mulai mencatat.'}</div></td></tr>`
        }</tbody></table></div>
    </div>`;
  $$('[data-status]').forEach((b) => (b.onclick = () => setQ('status', b.dataset.status)));
  $('#catSel').onchange = (e) => setQ('category', e.target.value);
  $('#sortSel').onchange = (e) => setQ('sort', e.target.value);
  $('#taskSearch').onsubmit = (e) => { e.preventDefault(); setQ('q', $('input', e.target).value.trim()); };
  $('#addTask').onclick = () => taskForm();
  $$('tr[data-id] [data-a]').forEach((b) =>
    (b.onclick = async () => {
      const t = tasks.find((x) => x.id === Number(b.closest('tr').dataset.id));
      if (b.dataset.a === 'edit') taskForm(t);
      if (b.dataset.a === 'remind') reminderForm({ task_id: t.id, title: `Follow-up: ${t.title}` });
      if (b.dataset.a === 'done') {
        await api(`/tasks/${t.id}`, { method: 'PUT', body: { status: t.status === 'selesai' ? 'proses' : 'selesai' } });
        toast(t.status === 'selesai' ? 'Dibuka kembali' : 'Mantap, pekerjaan selesai! ✅', t.title, 'ok');
        route();
      }
      if (b.dataset.a === 'del' && (await confirmBox('Hapus pekerjaan?', `"${t.title}" dan pengingat terkait akan dihapus permanen.`))) {
        await api(`/tasks/${t.id}`, { method: 'DELETE' });
        toast('Pekerjaan dihapus', t.title);
        route();
      }
    })
  );
  if (q.get('new')) {
    history.replaceState(null, '', '#/tasks');
    taskForm({}, q.get('project') ? { project_id: Number(q.get('project')) } : q.get('deadline') ? { deadline: q.get('deadline') } : {});
  }
}

// ================= Kalender =================
let calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
async function pageCalendar() {
  const [tasks, rems] = await Promise.all([api('/tasks'), api('/reminders')]);
  const y = calMonth.getFullYear(), mo = calMonth.getMonth();
  const start = new Date(y, mo, 1);
  start.setDate(1 - ((start.getDay() + 6) % 7)); // mulai Senin
  const key = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const ev = {};
  const push = (d, html) => ((ev[key(d)] ||= []).push(html));
  tasks.filter((t) => t.deadline).forEach((t) =>
    push(new Date(t.deadline), `<div class="ev task ${t.status === 'selesai' ? 'done' : isLate(t) ? 'late' : ''}" data-task="${t.id}" title="${esc(t.title)} — ${fmtDate(t.deadline)}">${new Date(t.deadline).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} ${esc(t.title)}</div>`));
  rems.filter((r) => !r.done).forEach((r) =>
    push(new Date(r.remind_at), `<div class="ev rem" data-rem="${r.id}" title="${esc(r.title)}">⏰ ${esc(r.title)}</div>`));
  const today = key(new Date());
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    if (i === 35 && d.getMonth() !== mo) break;
    cells += `<div class="day ${d.getMonth() !== mo ? 'out' : ''} ${key(d) === today ? 'today' : ''}" data-date="${toLocalInput(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 17).toISOString())}">
      <span class="d">${d.getDate()}</span>${(ev[key(d)] || []).slice(0, 4).join('')}${(ev[key(d)] || []).length > 4 ? `<span class="muted" style="font-size:11px">+${ev[key(d)].length - 4} lagi</span>` : ''}</div>`;
  }
  view().innerHTML = `
    <div class="page-head"><h1>Kalender</h1>
      <button class="btn ghost" id="prevM">${icon('left')}</button>
      <b style="font-size:18px;min-width:170px;text-align:center">${calMonth.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}</b>
      <button class="btn ghost" id="nextM">${icon('right')}</button>
      <button class="btn ghost" id="todayM">Hari ini</button></div>
    <div class="card" style="padding:0;overflow:hidden">
      <div class="cal">${['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((d) => `<div class="dow">${d}</div>`).join('')}${cells}</div>
    </div>
    <p class="muted">Klik tanggal kosong untuk menambah pekerjaan dengan deadline di hari itu. <span class="ev task" style="display:inline">Deadline</span> <span class="ev rem" style="display:inline">Pengingat</span></p>`;
  $('#prevM').onclick = () => { calMonth = new Date(y, mo - 1, 1); route(); };
  $('#nextM').onclick = () => { calMonth = new Date(y, mo + 1, 1); route(); };
  $('#todayM').onclick = () => { calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1); route(); };
  $$('.day').forEach((el) => (el.onclick = (e) => {
    const tId = e.target.dataset.task, rId = e.target.dataset.rem;
    if (tId) return taskForm(tasks.find((t) => t.id === Number(tId)));
    if (rId) return reminderForm(rems.find((r) => r.id === Number(rId)));
    taskForm({}, { deadline: fromLocalInput(el.dataset.date) });
  }));
}

// ================= Pengingat =================
async function reminderForm(r = {}) {
  const tasks = await api('/tasks?status=aktif').catch(() => []);
  const def = r.remind_at || new Date(Date.now() + 36e5).toISOString();
  modal(r.id ? 'Edit Pengingat' : 'Tambah Pengingat', `
    <div class="field"><label>Judul pengingat *</label><input name="title" required value="${esc(r.title)}" placeholder="mis. Cek backup server mingguan"></div>
    <div class="field"><label>Catatan</label><textarea name="note" placeholder="Opsional">${esc(r.note)}</textarea></div>
    <div class="row">
      <div class="field"><label>Waktu *</label><input type="datetime-local" name="remind_at" required value="${toLocalInput(def)}"></div>
      <div class="field"><label>Ulangi</label><select name="repeat">${options(S.meta.REPEAT, r.repeat || 'none', REPEAT_LABEL)}</select></div>
    </div>
    <div class="field"><label>Terkait pekerjaan</label><select name="task_id"><option value="">— tidak ada —</option>${tasks.map((t) => `<option value="${t.id}" ${t.id === r.task_id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></div>`, {
    onSubmit: async (d) => {
      const body = { ...d, remind_at: fromLocalInput(d.remind_at), task_id: d.task_id || null };
      if (r.id) await api(`/reminders/${r.id}`, { method: 'PUT', body: { ...body, done: false } });
      else await api('/reminders', { method: 'POST', body });
      toast('Pengingat disimpan', `${d.title} — ${fmtDate(body.remind_at)}`, 'ok');
      if (window.Notification?.permission === 'default') askPermission();
      route();
    },
  });
}

async function pageReminders() {
  const rems = await api('/reminders');
  const active = rems.filter((r) => !r.done), done = rems.filter((r) => r.done);
  const row = (r) => `<tr data-id="${r.id}">
      <td><div class="title">${esc(r.title)}</div><div class="sub">${esc(r.note || '')}</div></td>
      <td><div>${fmtDate(r.remind_at)}</div>${r.done ? '' : `<div class="sub">${relTime(r.remind_at)}</div>`}</td>
      <td>${REPEAT_LABEL[r.repeat]}</td>
      <td>${r.task_title ? esc(r.task_title) : '<span class="muted">—</span>'}</td>
      <td>${r.done ? '<span class="pill green">Terkirim</span>' : '<span class="pill blue">Aktif</span>'}</td>
      <td><div class="act">${r.done ? `<button data-a="again" title="Aktifkan lagi">${icon('undo')}</button>` : `<button data-a="done" title="Tandai selesai">${icon('check')}</button>`}
        <button data-a="edit" title="Edit">${icon('edit')}</button><button data-a="del" class="del" title="Hapus">${icon('trash')}</button></div></td></tr>`;
  const table = (list, emptyTxt) => `<div class="table-wrap"><table class="tbl"><thead><tr><th>Pengingat</th><th>Waktu</th><th>Ulangi</th><th>Pekerjaan</th><th>Status</th><th style="width:1%">Aksi</th></tr></thead>
      <tbody>${list.length ? list.map(row).join('') : `<tr><td colspan="6" class="empty">${emptyTxt}</td></tr>`}</tbody></table></div>`;
  view().innerHTML = `
    <div class="page-head"><h1>Pengingat</h1>
      <button class="btn ghost" id="testNotif">${icon('bell')}Tes Notifikasi</button>
      <button class="btn" id="addRem">${icon('plus')}Tambah Pengingat</button></div>
    ${permBanner()}
    <div class="card"><div class="card-head"><h2>Akan Datang</h2></div>${table(active, 'Belum ada pengingat aktif.')}</div>
    <div class="card"><div class="card-head"><h2>Riwayat</h2></div>${table(done.slice(0, 30), 'Belum ada riwayat.')}</div>`;
  bindPerm();
  $('#addRem').onclick = () => reminderForm();
  $('#testNotif').onclick = async () => {
    if (window.Notification?.permission !== 'granted') await askPermission();
    await api('/reminders', { method: 'POST', body: { title: 'Tes notifikasi ITDesk', note: 'Kalau kamu melihat ini, notifikasi sudah berfungsi 🎉', remind_at: new Date(Date.now() + 5000).toISOString() } });
    toast('Pengingat tes dijadwalkan', 'Notifikasi akan muncul dalam ±30 detik.');
    setTimeout(pollNotifications, 32000);
    route();
  };
  $$('tr[data-id] [data-a]').forEach((b) =>
    (b.onclick = async () => {
      const r = rems.find((x) => x.id === Number(b.closest('tr').dataset.id));
      if (b.dataset.a === 'edit') return reminderForm(r);
      if (b.dataset.a === 'done') await api(`/reminders/${r.id}`, { method: 'PUT', body: { done: true } });
      if (b.dataset.a === 'again') {
        const at = new Date(r.remind_at) > new Date() ? r.remind_at : new Date(Date.now() + 36e5).toISOString();
        await api(`/reminders/${r.id}`, { method: 'PUT', body: { done: false, remind_at: at } });
      }
      if (b.dataset.a === 'del') {
        if (!(await confirmBox('Hapus pengingat?', r.title))) return;
        await api(`/reminders/${r.id}`, { method: 'DELETE' });
      }
      route();
    })
  );
}

// ================= Notifikasi =================
async function pageNotifications() {
  const { items } = await api('/notifications');
  view().innerHTML = `
    <div class="page-head"><h1>Notifikasi</h1>
      <button class="btn ghost" id="clearRead">${icon('trash')}Hapus yang sudah dibaca</button>
      <button class="btn" id="readAll">${icon('check')}Tandai semua dibaca</button></div>
    ${permBanner()}
    <div class="card" style="padding:8px 0">${items.length ? items.map(notifRow).join('') : `<div class="empty">${icon('inbox')}<div>Belum ada notifikasi</div></div>`}</div>`;
  bindPerm();
  bindNotifRows(view());
  $('#readAll').onclick = async () => { await api('/notifications/read', { method: 'POST', body: {} }); setUnread(0); route(); };
  $('#clearRead').onclick = async () => { await api('/notifications', { method: 'DELETE' }); route(); };
}

// ================= Inventaris website =================
function projectForm(p = {}) {
  modal(p.id ? 'Edit Website / Proyek' : 'Tambah Website / Proyek', `
    <div class="row">
      <div class="field"><label>Nama website / proyek *</label><input name="name" required value="${esc(p.name)}" placeholder="mis. Company Profile PT Maju"></div>
      <div class="field"><label>Klien / pemilik</label><input name="client" value="${esc(p.client)}" placeholder="mis. Divisi Marketing"></div>
    </div>
    <div class="field"><label>Lokasi folder</label><input name="folder_path" value="${esc(p.folder_path)}" placeholder="mis. D:\\Projects\\web-maju atau /var/www/maju"></div>
    <div class="row">
      <div class="field"><label>URL website</label><input name="url" value="${esc(p.url)}" placeholder="https://…"></div>
      <div class="field"><label>Repository</label><input name="repo_url" value="${esc(p.repo_url)}" placeholder="https://github.com/…"></div>
    </div>
    <div class="row">
      <div class="field"><label>Teknologi (pisahkan koma)</label><input name="tech_stack" value="${esc(p.tech_stack)}" placeholder="Laravel, MySQL, Tailwind"></div>
      <div class="field"><label>Hosting / server</label><input name="hosting" value="${esc(p.hosting)}" placeholder="mis. Hostinger, VPS 10.0.0.5"></div>
    </div>
    <div class="field"><label>Status</label><select name="status">${options(S.meta.PROJECT_STATUS, p.status || 'aktif', PROJ_LABEL)}</select></div>
    <div class="field"><label>Catatan (struktur folder, kredensial disimpan di tempat aman, dsb.)</label><textarea name="notes" rows="6" placeholder="mis.&#10;/public  → aset statis&#10;/app     → source code&#10;DB: maju_db (backup harian)">${esc(p.notes)}</textarea></div>`, {
    wide: true,
    onSubmit: async (d) => {
      const saved = p.id ? await api(`/projects/${p.id}`, { method: 'PUT', body: d }) : await api('/projects', { method: 'POST', body: d });
      toast('Tersimpan', saved.name, 'ok');
      location.hash = `#/projects/${saved.id}`;
      route();
    },
  });
}
const copyBtn = (txt) => `<button title="Salin" data-copy="${esc(txt)}">${icon('copy')}</button>`;
function bindCopy(root = view()) {
  $$('[data-copy]', root).forEach((b) => (b.onclick = async (e) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Disalin ke clipboard', b.dataset.copy, 'ok'); }
    catch { toast('Gagal menyalin', '', 'err'); }
  }));
}
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : u ? 'https://' + u : '');

async function pageProjects(parts, q) {
  if (parts[1]) return pageProjectDetail(Number(parts[1]));
  const search = q.get('q') || '';
  const list = await api(`/projects?q=${encodeURIComponent(search)}`);
  view().innerHTML = `
    <div class="page-head"><h1>Website & Folder</h1><button class="btn" id="addProj">${icon('plus')}Tambah Website</button></div>
    <div class="toolbar"><span class="muted">Inventaris folder website yang sudah kamu buat, lengkap dengan catatan & file.</span><div class="grow"></div>
      <form id="projSearch"><input class="input-search" placeholder="Cari nama, klien, folder…" value="${esc(search)}"></form></div>
    ${list.length ? `<div class="proj-grid">${list.map((p) => `
      <div class="proj" data-id="${p.id}">
        <div class="ph"><div class="folder">${icon('folder')}</div><div style="flex:1;min-width:0"><h3>${esc(p.name)}</h3><div class="client">${esc(p.client || 'Tanpa klien')}</div></div>
          <span class="label small ${p.status === 'aktif' ? 'selesai' : p.status === 'maintenance' ? 'pending' : 'todo'}">${PROJ_LABEL[p.status]}</span></div>
        ${p.folder_path ? `<div class="path"><span style="flex:1">${esc(p.folder_path)}</span>${copyBtn(p.folder_path)}</div>` : ''}
        ${p.tech_stack ? `<div class="chips">${p.tech_stack.split(',').map((x) => x.trim()).filter(Boolean).map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : ''}
        <div class="meta"><span>${icon('file')}${p.file_count} file · ${fmtSize(p.total_size)}</span><span>${icon('task')}${p.open_tasks} aktif</span></div>
      </div>`).join('')}</div>`
      : `<div class="card empty">${icon('folder')}<div>${search ? 'Tidak ada yang cocok.' : 'Belum ada website. Tambahkan untuk mulai menginventaris folder & file.'}</div></div>`}`;
  $('#addProj').onclick = () => projectForm();
  $('#projSearch').onsubmit = (e) => { e.preventDefault(); const v = $('input', e.target).value.trim(); location.hash = `#/projects${v ? '?q=' + encodeURIComponent(v) : ''}`; };
  $$('.proj').forEach((el) => (el.onclick = () => (location.hash = `#/projects/${el.dataset.id}`)));
  bindCopy();
  setActiveNav('projects');
}

async function pageProjectDetail(id) {
  const p = await api(`/projects/${id}`);
  setActiveNav('projects');
  view().innerHTML = `
    <a class="back" href="#/projects">${icon('left')}Kembali ke daftar</a>
    <div class="page-head"><h1>${esc(p.name)}</h1>
      <button class="btn ghost" id="editProj">${icon('edit')}Edit</button>
      <button class="btn danger" id="delProj">${icon('trash')}Hapus</button></div>
    <div class="grid-2">
      <div>
        <div class="card"><div class="card-head"><h2>Detail</h2><span class="label ${p.status === 'aktif' ? 'selesai' : p.status === 'maintenance' ? 'pending' : 'todo'}">${PROJ_LABEL[p.status]}</span></div>
          <dl class="kv">
            <dt>Klien</dt><dd>${esc(p.client) || '—'}</dd>
            <dt>Folder</dt><dd>${p.folder_path ? `<div class="path"><span style="flex:1">${esc(p.folder_path)}</span>${copyBtn(p.folder_path)}</div>` : '—'}</dd>
            <dt>URL</dt><dd>${p.url ? `<a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.url)}</a>` : '—'}</dd>
            <dt>Repository</dt><dd>${p.repo_url ? `<a href="${esc(safeUrl(p.repo_url))}" target="_blank" rel="noopener">${esc(p.repo_url)}</a>` : '—'}</dd>
            <dt>Teknologi</dt><dd>${p.tech_stack ? `<div class="chips">${p.tech_stack.split(',').map((x) => x.trim()).filter(Boolean).map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : '—'}</dd>
            <dt>Hosting</dt><dd>${esc(p.hosting) || '—'}</dd>
            <dt>Dibuat</dt><dd>${fmtDate(p.created_at)}</dd>
            <dt>Diperbarui</dt><dd>${fmtDate(p.updated_at)}</dd>
          </dl></div>
        <div class="card"><div class="card-head"><h2>Catatan</h2></div><div class="notes">${esc(p.notes) || '<span class="muted">Belum ada catatan.</span>'}</div></div>
      </div>
      <div>
        <div class="card"><div class="card-head"><h2>File (${p.files.length})</h2></div>
          <label class="drop" id="drop">${icon('upload')}<div><b>Klik untuk pilih file</b> atau seret ke sini</div><div style="font-size:12px;margin-top:4px">Maks ${S.meta.MAX_UPLOAD_MB} MB per file · bisa banyak sekaligus (zip, sql, pdf, gambar, dll.)</div>
            <input type="file" multiple hidden id="fileInput"></label>
          <input class="input-search mt" id="fileNote" placeholder="Keterangan file (opsional)…" style="width:100%;background-image:none;padding-left:16px">
          <div class="mt">${p.files.length ? p.files.map((f) => `<div style="display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid #f0f0f0" data-fid="${f.id}">
              <span class="file-ic">${icon('file')}</span><div style="flex:1;min-width:0"><div class="title" style="word-break:break-all">${esc(f.original_name)}</div>
              <div class="sub">${fmtSize(f.size)} · ${fmtDate(f.created_at)}${f.note ? ' · ' + esc(f.note) : ''}</div></div>
              <div class="act"><a href="/api/files/${f.id}" title="Unduh" style="display:inline-flex"><button type="button">${icon('download')}</button></a><button class="del" data-del-file title="Hapus">${icon('trash')}</button></div></div>`).join('')
            : '<p class="muted">Belum ada file. Upload arsip folder, dump database, dokumen serah terima, dll.</p>'}</div>
        </div>
        <div class="card"><div class="card-head"><h2>Pekerjaan Terkait</h2><a class="btn sm" href="#/tasks?new=1&project=${p.id}">${icon('plus')}Tambah</a></div>
          ${p.tasks.length ? p.tasks.map((t) => `<div style="display:flex;gap:10px;align-items:center;padding:10px 0;border-bottom:1px solid #f0f0f0"><div style="flex:1"><div class="title">${esc(t.title)}</div><div class="sub">${t.deadline ? 'Deadline ' + fmtDate(t.deadline) : 'Tanpa deadline'}</div></div>${statusLabel(t)}</div>`).join('') : '<p class="muted">Belum ada pekerjaan terkait.</p>'}
        </div>
      </div>
    </div>`;
  bindCopy();
  $('#editProj').onclick = () => projectForm(p);
  $('#delProj').onclick = async () => {
    if (!(await confirmBox('Hapus website ini?', `"${p.name}" beserta ${p.files.length} file-nya akan dihapus permanen.`))) return;
    await api(`/projects/${p.id}`, { method: 'DELETE' });
    toast('Dihapus', p.name);
    location.hash = '#/projects';
  };
  const upload = async (files) => {
    if (!files.length) return;
    const list = [...files];
    const big = list.find((f) => f.size > S.meta.MAX_UPLOAD_MB * 1048576);
    if (big) return toast('File terlalu besar', `${big.name} melebihi ${S.meta.MAX_UPLOAD_MB} MB`, 'err');
    const note = $('#fileNote').value;
    const drop = $('#drop');
    const done = [];
    try {
      // upload langsung dari browser ke Vercel Blob (melewati batas 4,5 MB fungsi serverless)
      const { upload: blobUpload } = await import('https://esm.sh/@vercel/blob@2.9.0/client');
      for (const [i, f] of list.entries()) {
        drop.innerHTML = `<div><b>Mengunggah ${i + 1}/${list.length}:</b> ${esc(f.name)} <span id="upPct">0%</span></div>`;
        const blob = await blobUpload(`projects/${p.id}/${f.name}`, f, {
          access: 'public',
          handleUploadUrl: '/api/blob/upload',
          clientPayload: JSON.stringify({ projectId: p.id }),
          multipart: f.size > 8 * 1048576,
          onUploadProgress: ({ percentage }) => { const el = $('#upPct'); if (el) el.textContent = Math.round(percentage) + '%'; },
        });
        done.push({ url: blob.url, name: f.name, size: f.size, mime: f.type });
      }
    } catch (err) {
      toast('Upload gagal', err.message, 'err');
    }
    if (done.length) {
      try {
        const r = await api(`/projects/${p.id}/files`, { method: 'POST', body: { files: done, note } });
        toast('Upload berhasil', `${r.count} file tersimpan`, 'ok');
      } catch (err) { toast('Gagal mencatat file', err.message, 'err'); }
    }
    route();
  };
  $('#fileInput').onchange = (e) => upload(e.target.files);
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => upload(e.dataTransfer.files));
  $$('[data-del-file]').forEach((b) => (b.onclick = async () => {
    const fid = b.closest('[data-fid]').dataset.fid;
    if (!(await confirmBox('Hapus file?', 'File akan dihapus permanen dari server.'))) return;
    await api(`/files/${fid}`, { method: 'DELETE' });
    route();
  }));
}

// ================= Pengaturan =================
async function pageSettings() {
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const permTxt = { granted: '✅ Diizinkan', denied: '⛔ Diblokir (ubah lewat ikon gembok di address bar)', default: '⚪ Belum diatur', unsupported: 'Browser tidak mendukung' }[perm];
  view().innerHTML = `
    <div class="page-head"><h1>Pengaturan</h1></div>
    <div class="grid-2">
      <form class="card" id="profileForm"><div class="card-head"><h2>Profil</h2></div>
        <div class="row"><div class="field"><label>Nama</label><input name="name" value="${esc(S.me.name)}" required></div>
        <div class="field"><label>Jabatan</label><input name="role_title" value="${esc(S.me.role_title)}"></div></div>
        <div class="field"><label>Email</label><input value="${esc(S.me.email)}" disabled></div>
        <div class="card-head" style="margin:24px 0 16px"><h2 style="font-size:18px">Ganti Password</h2></div>
        <div class="row"><div class="field"><label>Password lama</label><input type="password" name="old_password" autocomplete="current-password"></div>
        <div class="field"><label>Password baru</label><input type="password" name="new_password" minlength="6" autocomplete="new-password"></div></div>
        <button class="btn">Simpan Profil</button></form>
      <div class="card"><div class="card-head"><h2>Notifikasi</h2></div>
        <dl class="kv" style="grid-template-columns:1fr"><dt>Izin notifikasi browser</dt><dd>${permTxt}</dd></dl>
        <div class="toolbar mt">${perm !== 'granted' && perm !== 'unsupported' ? `<button class="btn" data-perm>${icon('bell')}Aktifkan</button>` : ''}
          <label style="display:flex;align-items:center;gap:8px;font-weight:600"><input type="checkbox" id="soundChk" ${localStorage.getItem('itdesk:sound') !== 'off' ? 'checked' : ''}> Bunyi saat ada notifikasi</label></div>
        <p class="muted" style="line-height:1.6">Pengingat & peringatan deadline dibuat oleh server setiap 30 detik. Notifikasi browser muncul selama ITDesk terbuka di salah satu tab (boleh di belakang / diminimalkan). Peringatan otomatis: <b>24 jam sebelum deadline</b> dan <b>saat lewat deadline</b>.</p>
      </div>
    </div>`;
  bindPerm();
  $('#soundChk').onchange = (e) => localStorage.setItem('itdesk:sound', e.target.checked ? 'on' : 'off');
  $('#profileForm').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target).entries());
    if (!d.new_password) { delete d.new_password; delete d.old_password; }
    try {
      await api('/me', { method: 'PUT', body: d });
      S.me = await api('/me');
      paintUser();
      toast('Profil disimpan', '', 'ok');
      route();
    } catch (err) { toast('Gagal', err.message, 'err'); }
  };
}

// ================= boot =================
async function boot() {
  try {
    S.me = await api('/me');
  } catch {
    showAuth();
    return;
  }
  S.meta = S.meta || (await api('/meta'));
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderNav();
  paintUser();
  startPolling();
  route();
}
setAuthMode('login');
boot();
