# ITDesk — Pencatat Pekerjaan IT Support

Aplikasi web (SaaS, multi-user) untuk mencatat pekerjaan IT Support. Tampilannya mengikuti DashStack Admin Dashboard UI Kit.

## Fitur
- **Dashboard**: total pekerjaan, yang aktif, yang selesai, yang lewat deadline, grafik pekerjaan selesai per hari, deadline terdekat, dan ringkasan per kategori.
- **Pekerjaan**: tambah, edit, hapus, dan tandai selesai. Ada kategori, prioritas, deadline, pemohon, lokasi, filter, pencarian, dan export CSV.
- **Kalender**: tampilan bulanan berisi deadline dan pengingat. Klik tanggal untuk menambah pekerjaan.
- **Pengingat**: sekali jalan atau berulang (harian, mingguan, bulanan), dan bisa dikaitkan ke pekerjaan.
- **Notifikasi**: muncul di aplikasi (ikon lonceng dan toast), sebagai notifikasi browser/desktop, dan dengan bunyi.
  Peringatan otomatis dikirim 24 jam sebelum deadline dan saat deadline terlewat.
- **Website & Folder**: inventaris website yang pernah dibuat, berisi lokasi folder, URL, repo, teknologi, hosting, catatan, dan upload file (maksimal 50 MB per file).

## Menjalankan
```bash
npm install
npm start            # http://localhost:3000
PORT=8080 npm start  # port lain
```
Data tersimpan di `data/itdesk.db` (SQLite), dan file upload di `data/uploads/`. Back up folder `data/` secara berkala.

## Catatan
- Notifikasi browser hanya muncul selama ITDesk terbuka di salah satu tab (boleh di belakang).
  Agar notifikasi tetap jalan saat tab ditutup, perlu Web Push (VAPID) yang belum dipasang.
- Untuk online/production, jalankan di belakang HTTPS (misalnya Nginx + Let's Encrypt) dengan `NODE_ENV=production`
  supaya cookie login aman. Notifikasi browser memang hanya jalan di HTTPS atau localhost.
