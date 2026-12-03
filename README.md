# WA-Bot — WhatsApp Gateway Platform

> **Versi 4.1.0** — Edisi Web Messaging, Blast, Kontak Per-Device & Upload Hardening

WA-Bot adalah platform WhatsApp Gateway multi-sesi yang dibangun di atas Node.js + Baileys. Mendukung multi-device, role-based access (admin/user), autentikasi via Google OAuth & lokal, antrean pengiriman otomatis, serta integrasi webhook HMAC untuk otomasi seperti n8n.

---

## ✨ Yang Baru di v4.1.0

### 💬 Menu Messages Lengkap (Kirim Manual, Blast & Status Realtime)
- **New Message & Blast dari Web** (`/users/messages`) — Kirim pesan ke 1 nomor atau banyak tujuan sekaligus (maksimal 200 penerima teks atau 50 penerima dengan lampiran media).
- **Pilih Kontak / Grup & Normalisasi Otomatis** — Ambil penerima dari kontak/grup tersinkron per device (kontak yang sudah dipilih ditampilkan paling atas dengan penanda `Dipilih`) maupun input manual (`08...`, `+62...`, `@s.whatsapp.net`, `@lid`, `@g.us`) dengan deduplikasi otomatis.
- **Personalisasi `{nama}`** — Sapaan dinamis menggunakan nama kontak tersimpan, disertai opsi sapaan cadangan (`nameFallback`).
- **Jeda Blast Opsional** — Pilihan interval jeda antar pesan (`0`, `3`, `5`, atau `10` detik + jitter) langsung di queue worker.
- **Media Sesuai Izin Device** — Lampiran media pada compose web mengikuti pengaturan admin pada masing-masing device (`allowMedia`, `maxFileSize`, `allowedMimeTypes`).
- **Monitoring & Kontrol Antrean** — Ringkasan KPI (`Total`, `Sent`, `Pending`, `Failed`), pencarian `q`, modal detail pesan, tombol **Retry** (`failed`) & **Batal** (`pending`), serta pembaruan status **realtime via Socket.IO** (`outgoing-message-status`).

### 👥 Kontak Terisolasi Per Device & Auto-Sync
- **Isolasi Kontak Per Device** (`/users/contacts`) — Setiap device memiliki daftar kontak tersendiri (`accountId`), disortir alfabetis sesuai nama, dan dideduplikasi antara format `@lid` dan `@s.whatsapp.net`.
- **Filter Multi-Device Lebih Jelas** — Pengguna dengan lebih dari 1 device diminta memilih device terlebih dahulu sebelum daftar kontak ditampilkan; pemetaan manual dihapus karena resolusi kontak berjalan otomatis.

### 🛡️ Upload Validation & Security Hardening Lanjutan
- **Perbaikan Deteksi Magic-Bytes `file-type` (ESM)** — Menggunakan `import('file-type')` secara asinkron dengan pemetaan akurat untuk `.docx`/`.xlsx`/`.pptx`, `.doc`/`.xls`/`.ppt`, container Ogg (`audio/ogg`, `audio/oga`), dan file teks aman sambil memblokir MIME berbahaya (`text/html`, `image/svg+xml`, skrip).
- **Hardening Tambahan & Unit Test** — Validasi URL SSRF/DNS/IPv6, proteksi open redirect, sanitasi SQL `LIKE`, serta cakupan unit test Node (`tests/security.test.js`, `tests/contacts.test.js`, `tests/messages.test.js`).

---

## 🧭 Menu Dashboard (v4.0.0+)

- `/users/dashboard` — Panel operasional user (KPI, daftar device, aktivitas terbaru)
- `/users/devices` — My Devices: daftar device personal + QR connect/disconnect/delete
- `/users/messages` — Messages: kirim manual/blast, KPI, filter/search, detail, Retry/Batal, status realtime
- `/users/contacts` — Contacts: daftar kontak & grup tersinkron otomatis per device
- `/users/activity` — Activity: feed chronological pesan masuk & keluar
- `/users/profile` — Profile: edit nama, email, dan ganti password
- `/panduan` — Panduan penggunaan aplikasi
- `/admin/dashboard` — Control center admin
- `/admin/devices` — All Devices: monitoring semua device user + kontrol media & MIME
- `/admin/users` — Manajemen user, role/status, dan batas sesi
- `/admin/logs` — System Logs: log aktivitas global + filter tipe & status
- `/admin/settings` — Platform Settings: konfigurasi sistem via UI

---

## 🔐 Fitur Keamanan Utama

- **Constant-Time API Key Comparison** — anti timing attack
- **Anti-Enumeration** — kegagalan autentikasi API mengembalikan HTTP `401` generik
- **SSRF Protection** — DNS re-validation + private/IMDS IP blocking
- **HTTPS-Only Webhook** + HMAC Signature (`X-WA-Signature`)
- **Axios Hardening** — timeout, batas ukuran response/request, redirect off
- **File Ownership Validation** — user hanya bisa mengakses file miliknya
- **Rate Limiting** — pembatasan request endpoint sensitif & auth
- **Auto Cleanup Temp Files** — pembersihan berkala & saat startup
- **CSRF Protection & Sanitasi** — seluruh form POST memakai CSRF token serta validasi/sanitasi input

---

## 🏗️ Arsitektur Frontend

```
views/
├── landing-page.ejs
├── login.ejs
├── terms.ejs
├── terms-onboarding.ejs
├── panduan.ejs
├── dashboard.ejs          ← user dashboard
├── admin-dashboard.ejs    ← admin control center
├── user-management.ejs
├── user-devices.ejs
├── user-devices-new.ejs
├── user-messages.ejs
├── user-contacts.ejs
├── user-activity.ejs
├── user-profile.ejs
├── admin-devices.ejs
├── admin-logs.ejs
├── admin-settings.ejs
├── error.ejs
└── partials/
    ├── core/          → head, scripts, flash-alert, page-header, empty-state, confirm-modal
    ├── nav/           → topbar-public, topbar-app, sidebar-user, sidebar-admin
    ├── landing/       → hero, feature-grid, security-section, use-case-section, cta-footer
    ├── dashboard-user/  → kpi-cards, device-table, recent-activity, quick-actions
    ├── dashboard-admin/ → kpi-cards, system-health, recent-users, audit-feed, admin-actions
    └── terms/         → hero, toc, sections
```

---

## ⚠️ Disclaimer
**Proyek ini bukan API resmi WhatsApp.**

Aplikasi ini menggunakan WhatsApp Web automation (Baileys). Penggunaan untuk spam atau pelanggaran kebijakan dapat menyebabkan nomor diblokir permanen. Gunakan dengan bijak.

---

## 🛠️ Tech Stack

| Layer | Teknologi |
|---|---|
| Runtime | Node.js |
| Framework | Express.js 4.18 |
| Template | EJS 3.1 |
| CSS | Tailwind CSS + DaisyUI 4.x (CDN) |
| JS Interactivity | Alpine.js 3.x (CDN) |
| Icons | Lucide Icons (CDN) |
| Font | Inter (Google Fonts) |
| WhatsApp | Baileys (`baileys`) |
| Database | PostgreSQL + Sequelize |
| Auth | Passport.js (Google OAuth & Local) |
| Realtime | Socket.IO 4.7 |
| Security | Helmet, CSRF, Rate Limit, bcryptjs |

---

## 🚀 Instalasi & Uji

```bash
# 1. Clone
git clone https://github.com/thehanifz/wabot-dev.git
cd wabot-dev

# 2. Install dependencies
npm install

# 3. Setup environment
cp .env.example .env
# Edit .env sesuai konfigurasi PostgreSQL, BASE_URL, dan kunci rahasia Anda

# 4. Jalankan migrasi database (jika diperlukan)
npx sequelize-cli db:migrate

# 5. Jalankan aplikasi atau unit test
npm start
NODE_ENV=test node --test tests/*.test.js
```

---

## ✅ Status

**v4.1.0** — Production Ready — Web Messaging, Blast Realtime, Kontak Per-Device & Upload Hardening
