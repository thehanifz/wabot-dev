# Panduan Pengguna WA-Bot

**WA-Bot — WhatsApp Gateway** · `https://wa.thehanifz.my.id`
Versi panduan: 1.2 — 2 Desember 2026 · Berlaku untuk WA-Bot v4.0.0 (Bab 8 Kontak diperbarui: pemetaan LID + tombol Perbarui nama)

> WA-Bot adalah platform WhatsApp Gateway multi-device: satu nomor WhatsApp dihubungkan lewat scan QR, lalu bisa dipakai mengirim dan menerima pesan lewat dashboard web atau lewat API (mis. untuk otomasi n8n).
>
> **Penting:** WA-Bot **bukan API resmi WhatsApp**. Aplikasi ini memakai WhatsApp Web (Baileys). Jangan dipakai untuk spam atau pelanggaran kebijakan WhatsApp — nomor bisa diblokir permanen.

---

## Daftar isi

1. [Cara masuk (login)](#1-cara-masuk-login)
2. [Dashboard](#2-dashboard)
3. [Menambah device & menghubungkan WhatsApp](#3-menambah-device--menghubungkan-whatsapp)
4. [Status device & tombol aksi](#4-status-device--tombol-aksi)
5. [Pengaturan device (webhook, API key, media)](#5-pengaturan-device-webhook-api-key-media)
6. [Messages — riwayat pesan keluar](#6-messages--riwayat-pesan-keluar)
7. [Activity — feed aktivitas](#7-activity--feed-aktivitas)
8. [Kontak — buku alamat & nama pengirim](#8-kontak--buku-alamat--nama-pengirim)
9. [Profil](#9-profil)
10. [Mengirim pesan lewat API](#10-mengirim-pesan-lewat-api)
11. [Menerima pesan lewat webhook](#11-menerima-pesan-lewat-webhook)
12. [Mengunduh media pesan masuk](#12-mengunduh-media-pesan-masuk)
13. [Batasan & keamanan](#13-batasan--keamanan)
14. [Troubleshooting](#14-troubleshooting)
15. [FAQ](#15-faq)
16. [Template pesan sambutan untuk pengguna baru](#16-template-pesan-sambutan-untuk-pengguna-baru)

---

## 1. Cara masuk (login)

1. Buka **https://wa.thehanifz.my.id**.
2. Klik **Lanjutkan dengan Google** dan pilih akun Google yang sudah didaftarkan.
3. Saat pertama kali masuk, baca dan terima **Syarat & Ketentuan** — tanpa ini dashboard tidak bisa dipakai.
4. Setelah masuk, kamu langsung berada di **Dashboard**.

> Akun yang emailnya terdaftar sebagai admin akan melihat menu tambahan **Admin Panel** (monitoring semua device, log sistem, pengaturan platform). Panduan ini fokus ke menu pengguna biasa.

---

## 2. Dashboard

Dashboard adalah ringkasan — sekali lihat, kamu tahu kondisi semua devicemu:

| Bagian | Isinya |
|---|---|
| **Kartu KPI** | Total pesan, pesan gagal, device aktif, dan **server uptime** (lama server berjalan, bukan lama device terhubung). |
| **Tabel device** | Semua devicemu + statusnya + tombol aksi langsung (Connect / Reconnect / Disconnect / Batal — lihat Bab 4). |
| **Aktivitas Terakhir** | 8 aktivitas terbaru (pesan keluar + pesan masuk). |
| **Quick Actions** | Jalan pintas: Tambah Device Baru, Kelola Device, Riwayat Pesan, Lihat Log Aktivitas. |

Status di Dashboard **berubah secara live** (tanpa refresh) saat device terhubung, terputus, atau QR baru muncul.

---

## 3. Menambah device & menghubungkan WhatsApp

**Batas:** pengguna biasa maksimal **1 device**. Admin maksimal 999 device. Bila kuota habis, tombol "Tambah Device Baru" otomatis nonaktif.

### Langkah-langkah

1. Buka menu **My Devices** (atau klik **Tambah Device Baru** di Dashboard).
2. Klik **Tambah Device**, isi **nama device** (bebas, mis. "CS Toko" atau "Notifikasi Order"), lalu simpan.
3. Di kartu device yang baru dibuat, klik **Connect**.
4. **QR code** akan muncul di kartu device (biasanya dalam 10–30 detik).
5. Di HP, buka **WhatsApp → Pengaturan → Perangkat Tertaut → Tautkan Perangkat**, lalu **scan QR** tersebut.
6. Bila berhasil, status device berubah menjadi **Connected** (hijau). Sesi tersimpan — device tetap terhubung walau server di-restart.

> QR hanya berlaku singkat dan akan berganti sendiri bila belum di-scan. Bila QR tidak muncul setelah 30 detik, refresh halaman sekali lalu klik Connect lagi (lihat juga [Troubleshooting](#13-troubleshooting)).

---

## 4. Status device & tombol aksi

| Status | Artinya | Tombol yang tersedia |
|---|---|---|
| **Disconnected** (abu-abu) | Belum terhubung. | **Connect** — atau **Reconnect** bila device ini pernah terhubung sebelumnya. |
| **Menghubungkan…** (kuning) | Sedang mencoba terhubung / menunggu QR. | **Batal** — membatalkan percobaan koneksi. |
| **QR Code** (kuning) | QR tampil, menunggu di-scan dari HP. | **Batal** — membatalkan dan menutup QR. |
| **Connected** (hijau) | Terhubung dan siap mengirim/menerima pesan. | **Disconnect** — memutuskan koneksi (sesi dihapus, perlu scan ulang untuk menghubungkan lagi). |

Tombol lain di tiap kartu device:

- **Pengaturan (ikon gir)** — membuka pengaturan device (Bab 5).
- **Hapus (ikon tong sampah)** — menghapus device beserta seluruh sesinya. **Hati-hati: ini permanen.** Tombol Hapus disembunyikan selama device berstatus Menghubungkan…/QR Code, supaya tidak terhapus secara tidak sengaja di tengah percobaan koneksi.

### Alur bila koneksi gagal

1. Klik **Connect** → status "Menghubungkan…".
2. Bila gagal (mis. server WhatsApp menolak), status otomatis kembali ke **Disconnected** dan tombol Connect muncul lagi.
3. Bila prosesnya terasa macet (tidak ada perubahan setelah ~1 menit), klik **Batal**, tunggu status kembali ke Disconnected, lalu klik **Connect** lagi.
4. Bila tetap gagal berulang, lihat [Troubleshooting](#13-troubleshooting) — jangan menekan Connect berkali-kali tanpa jeda.

---

## 5. Pengaturan device (webhook, API key, media)

Klik **ikon gir** di kartu device untuk membuka pengaturan. Yang bisa diatur per device:

| Pengaturan | Keterangan |
|---|---|
| **Webhook URL** | Alamat HTTPS server kamu (mis. n8n) yang akan menerima pesan masuk. Kosong = pesan masuk hanya tersimpan di dashboard, tidak diteruskan ke mana-mana. Harus HTTPS dan publik. |
| **API Key** | Kunci rahasia untuk memakai API (Bab 10). Ditampilkan di kolom ini — klik ikon salin untuk menyalinnya, atau **buat ulang (regenerate)** bila key bocor / ingin diganti. Key lama langsung tidak berlaku setelah dibuat ulang. |
| **Izinkan Media** | Bila aktif, device boleh mengirim dan menerima file media (gambar, video, audio, dokumen). Bila nonaktif, pengiriman media via API akan ditolak (error 403). |
| **Ukuran file maks** | Batas ukuran file upload per device (default 15 MB). |
| **Tipe file yang diizinkan** | Daftar tipe MIME yang boleh dikirim, mis. `image/jpeg, image/png, application/pdf, video/mp4, audio/mpeg`. |

> **Jaga API key seperti password.** Siapa pun yang memegang API key + Session ID devicemu bisa mengirim pesan atas nama nomormu. Jangan tempel API key di screenshot, chat publik, atau kode yang dibagikan.

---

## 6. Messages — riwayat pesan keluar

Menu **Messages** menampilkan semua pesan **keluar** yang dikirim lewat API dari semua devicemu.

- **Filter status:** Semua / Pending (masih antre) / Sent (terkirim) / Failed (gagal). Pesan berstatus Failed menampilkan alasan gagal saat kursor diarahkan ke badge-nya.
- **Filter device:** pilih satu device untuk melihat hanya pesan dari device itu.
- **Pagination:** 20 pesan per halaman, filter ikut terbawa saat pindah halaman.

Catatan: pesan yang dikirim langsung dari HP (bukan lewat WA-Bot) tidak muncul di sini — yang tercatat hanya pesan yang lewat API/antrean WA-Bot.

---

## 7. Activity — feed aktivitas

Menu **Activity** adalah feed kronologis gabungan:

- **Pesan masuk** — lengkap dengan isi teks/caption (atau label `[Media]` bila berupa file).
- **Pesan keluar** — sama seperti di Messages.
- **Peristiwa sistem** — device terhubung, sedang menghubungkan, atau terputus.

Filter yang tersedia: **Semua / Masuk / Keluar / Peristiwa Sistem**, dengan pagination 20 item per halaman.

> Bedanya dengan Messages: Messages khusus pesan keluar. Activity adalah "buku harian" device — gabungan pesan masuk, pesan keluar, dan peristiwa sistem.

---

## 8. Kontak — buku alamat & nama pengirim

Menu **Kontak** (di sidebar, di bawah My Devices) adalah buku alamat WA-Bot: daftar semua nomor, LID, dan grup yang pernah berinteraksi dengan devicemu — beserta nama yang ditampilkan di halaman Activity dan Messages.

### Nama tampil otomatis

WhatsApp mengenal tiga bentuk pengirim — nomor HP (`628xxx@s.whatsapp.net`), LID (`xxx@lid`, ID privat pengganti nomor), dan grup (`xxx@g.us`). WA-Bot menampilkannya sebagai **nama** bila sudah dikenal, dengan urutan prioritas:

1. Nama yang kamu isi manual di halaman Kontak (selalu menang, tidak pernah ditimpa).
2. Nama dari buku alamat HP yang terhubung (dikumpulkan otomatis dari pesan masuk dan sinkronisasi kontak). **Untuk LID, ini yang dipakai begitu LID-nya terpetakan ke nomor HP** — nama yang tampil adalah nama simpananmu untuk nomor itu, bukan nama profil si pengirim. Bila nama buku alamat baru tersedia belakangan, ia menggantikan nama profil pengirim yang tampil sebelumnya.
3. Nama yang dipasang pengirim di WhatsApp-nya sendiri (dipakai bila nomor itu tidak ada di buku alamatmu).
4. Nomor HP diformat rapi (`+62 831-6499-6569`) — ini yang tampil bila nomornya sudah dikenal tapi tidak ada nama simpanan untuknya; bukan error.
5. Bila belum dikenal sama sekali (mis. LID baru), tampil kode aslinya — arahkan kursor untuk melihat JID lengkapnya.

Nama grup juga diambil otomatis dari WhatsApp dan disimpan, sehingga pesan grup tampil sebagai "Nama Grup — Nama Pengirim". Nama-nama ini terisi **bertahap** seiring pemakaian: begitu sebuah LID atau grup berhasil dipetakan, semua pesan lama dari pengirim yang sama ikut menampilkan namanya.

### Mengelola kontak manual

- **Cari & filter** — cari berdasarkan nama/nomor, filter berdasarkan jenis (kontak/grup) atau sumber nama.
- **Edit nama** — klik edit, isi nama yang kamu mau. Nama manual tidak akan pernah ditimpa oleh nama otomatis.
- **Tambah manual** — untuk nomor/LID/grup yang belum pernah berinteraksi, isi JID + nama sendiri.
- **Hapus** — menghapus entri membuat tampilannya kembali ke nama otomatis atau fallback di atas.

### Tombol "Perbarui nama"

Di atas daftar Kontak ada tombol **Perbarui nama**. Fungsinya memetakan LID yang belum punya nomor HP ke nomor HP-nya, supaya nama yang tampil mengikuti buku alamat HP kamu. Pemetaan berjalan otomatis lewat beberapa jalur:

- **Saat device terhubung** — begitu akun WhatsApp tersambung, WA-Bot menjalankan pemetaan latar untuk LID yang belum punya nomor (maks. 20 LID per jalan).
- **Tombol "Perbarui nama"** — jalankan sendiri kapan saja dari halaman Kontak; setiap klik memproses maks. 20 LID dan menampilkan ringkasan (berapa terpetakan, berapa gagal, berapa masih tanpa nama).
- **Otomatis dari WhatsApp** — saat WhatsApp membagikan nomor sebuah LID, atau saat sinkronisasi kontak membawa pasangan LID + nomor, pemetaannya tersimpan langsung.
- **Pesan masuk** — pesan baru dari pengirim yang belum dikenal tetap menyimpan nama profilnya, yang nanti digantikan nama buku alamat begitu pemetaan nomornya berhasil.

> Tips: bila ada LID yang belum menampilkan nama, klik **Perbarui nama** di halaman Kontak, atau isi manual di halaman ini. LID yang sudah terpetakan ke nomor HP tapi tetap tampil sebagai nomor (bukan nama) berarti nomor itu memang tidak punya nama simpanan di buku alamat HP kamu — bukan error.

---

## 9. Profil

Menu **Profil** untuk mengubah nama tampilan dan email, serta mengganti password akunmu. Perubahan langsung berlaku setelah disimpan.

---

## 10. Mengirim pesan lewat API

API WA-Bot bekerja dengan sistem **antrean**: request yang kamu kirim diterima dulu (respons `202 Accepted`), lalu dikirim oleh worker antrean ke WhatsApp. Cek status akhirnya (Sent/Failed) di halaman **Messages**.

### Autentikasi

Setiap request API wajib menyertakan:

- **API key** device — lewat header `x-api-key`, atau field `apiKey` di body.
- **Session ID** device — kode 8 karakter yang tampil di kartu device (mis. `2510DE15`), lewat field `sessionId` di body (atau query `?sessionId=`).

Tanpa salah satunya, server menjawab **401**.

### Format nomor tujuan (`to`)

Tulis nomor dalam format **JID WhatsApp**: nomor internasional **tanpa tanda `+`**, diikuti `@s.whatsapp.net`.

- Benar: `6281234567890@s.whatsapp.net`
- Salah: `081234567890`, `+6281234567890`, `6281234567890` (tanpa akhiran tidak akan diproses)

Untuk grup, gunakan JID grup (`<id-grup>@g.us`).

### 10.1 Kirim pesan teks — `POST /api/send`

```bash
curl -X POST https://wa.thehanifz.my.id/api/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: API_KEY_DEVICE" \
  -d '{
    "sessionId": "2510DE15",
    "to": "6281234567890@s.whatsapp.net",
    "text": "Halo! Pesananmu sudah dikirim."
  }'
```

Respons sukses (`202`):

```json
{ "message": "Pesan telah diterima dan ditambahkan ke antrian." }
```

### 10.2 Kirim media lewat URL atau Base64 — `POST /api/send` (field `media`)

```bash
curl -X POST https://wa.thehanifz.my.id/api/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: API_KEY_DEVICE" \
  -d '{
    "sessionId": "2510DE15",
    "to": "6281234567890@s.whatsapp.net",
    "text": "Katalog terbaru kami",
    "media": {
      "type": "image",
      "url": "https://contoh.com/katalog.jpg"
    }
  }'
```

Field `media`:

| Field | Keterangan |
|---|---|
| `type` | `image`, `video`, `audio`, atau `document`. |
| `url` | Link publik file (dipakai bila media lewat URL). |
| `data` | Isi file dalam Base64 (dipakai bila media dikirim langsung; sertakan juga `mimetype` dan `fileName`). |
| `mimetype` | Mis. `image/jpeg`, `application/pdf`. Bila kosong, dipakai nilai default sesuai tipe. |
| `fileName` | Nama file (khusus `document`). |

`text` menjadi caption bila dikirim bersama media. Pengiriman media hanya diizinkan bila **Izinkan Media** aktif di pengaturan device — bila tidak, server menjawab **403**.

### 10.3 Kirim media lewat upload file — `POST /api/send-media`

Untuk file yang diunggah langsung (multipart/form-data):

```bash
curl -X POST https://wa.thehanifz.my.id/api/send-media \
  -H "x-api-key: API_KEY_DEVICE" \
  -F "sessionId=2510DE15" \
  -F "to=6281234567890@s.whatsapp.net" \
  -F "text=Katalog terbaru" \
  -F "file=@/path/katalog.pdf"
```

Respons sukses (`202`):

```json
{ "message": "Pesan media telah diterima dan ditambahkan ke antrian." }
```

Jenis file dikenali otomatis dari tipenya (gambar / video / audio / dokumen) dan harus termasuk dalam daftar tipe yang diizinkan device.

### 10.4 Status & error API

| Kode | Arti | Yang perlu dilakukan |
|---|---|---|
| `202` | Diterima, masuk antrean (belum tentu terkirim). | Cek status akhir di halaman Messages. |
| `400` | Parameter tidak lengkap (`to` kosong, atau tidak ada `text`/`media`/file). | Lengkapi parameter. |
| `401` | API key salah / tidak ada, atau `sessionId` tidak disertakan. | Periksa API key di Pengaturan device dan pastikan `sessionId` benar. |
| `403` | Media tidak diizinkan untuk sesi ini. | Aktifkan **Izinkan Media** di Pengaturan device. |
| `429` | Terlalu banyak request (rate limit). | Tunggu, lalu ulangi dengan jeda. |
| `500` | Kesalahan server. | Coba lagi; bila berulang, hubungi admin. |

Status pesan di antrean: `pending` → `sent` atau `failed` (alasan gagal tersimpan dan bisa dilihat di halaman Messages).

> **Catatan untuk n8n:** pakai node HTTP Request ke endpoint di atas dengan autentikasi header `x-api-key` dan sertakan `sessionId` di body. Untuk menerima pesan masuk di n8n, isi **Webhook URL** di Pengaturan device dengan URL webhook n8n kamu (Bab 11).


---

## 11. Menerima pesan lewat webhook

Bila **Webhook URL** diisi di Pengaturan device, setiap pesan masuk akan diteruskan ke URL tersebut sebagai HTTP `POST` JSON:

```json
{
  "sessionId": "2510DE15",
  "type": "message.incoming",
  "timestamp": "2026-12-01T10:00:00.000Z",
  "data": {
    "from": "6281234567890@s.whatsapp.net",
    "to": "6289876543210@s.whatsapp.net",
    "content": "Halo, apakah stok masih ada?",
    "type": "text",
    "mediaUrl": null,
    "timestamp": "2026-12-01T10:00:00.000Z"
  }
}
```

Field penting di `data`: `from` (pengirim), `content` (isi teks/caption), `type` (`text`/`image`/`video`/`audio`/`document`), `mediaUrl` (link unduhan bila berupa media — lihat Bab 12).

**Keamanan webhook:**

- Header `X-WA-Signature: sha256=<hmac>` disertakan bila server mengonfigurasi `WEBHOOK_SECRET`. Verifikasi tanda tangan ini di server kamu sebelum memproses payload: `sha256 HMAC (raw body JSON, WEBHOOK_SECRET)`.
- Webhook URL **wajib HTTPS** dan mengarah ke alamat publik — URL yang mengarah ke IP privat (localhost, jaringan lokal) otomatis diblokir.
- Timeout 5 detik, maksimal 2 kali percobaan kirim. Bila server kamu tidak merespons tepat waktu, webhook dianggap gagal dan tidak dikirim ulang setelah itu.
- Bila Webhook URL kosong, pesan masuk **tetap tersimpan** dan bisa dilihat di halaman Activity — hanya tidak diteruskan ke mana-mana.

---

## 12. Mengunduh media pesan masuk

Media dari pesan masuk disimpan sementara di server dan bisa diunduh lewat API key:

```
GET https://wa.thehanifz.my.id/api/media/temp/<nama-file>?apiKey=<API_KEY_DEVICE>&sessionId=<SESSION_ID>
```

Bisa juga memakai header `x-api-key` atau `Authorization: Bearer <API_KEY>`. Link `mediaUrl` dari payload webhook (Bab 11) mengarah ke endpoint ini. File hanya bisa diakses oleh pemilik device yang bersangkutan; file yang sudah dihapus server akan menjawab `404`.

---

## 13. Batasan & keamanan

| Batasan | Nilai |
|---|---|
| Device per pengguna biasa | 1 (admin: 999) |
| Ukuran file upload (default) | 15 MB per device (bisa diubah di Pengaturan device) |
| Tipe file (default) | `image/jpeg`, `image/png`, `application/pdf`, `video/mp4`, `audio/mpeg` |
| Rate limit API | 100 request / 15 menit per IP |
| Rate limit login | 20 request / 15 menit |
| Webhook keluar | Timeout 5 detik, maks. 2 percobaan |
| Antrean pesan | Diproses berurutan per device (interval acak 0,3–2 detik antar pesan) |

**Keamanan yang aktif di platform:** perbandingan API key anti-timing-attack, proteksi SSRF (webhook ke IP privat diblokir), webhook HTTPS + tanda tangan HMAC, CSRF di semua form dashboard, sanitasi input, dan file media hanya bisa diakses pemiliknya.

**Aturan pakai yang wajib dipatuhi:**

1. Jangan kirim spam, pesan massal tanpa izin penerima, atau konten yang melanggar kebijakan WhatsApp.
2. Jangan bagikan API key, dan buat ulang key bila ada kemungkinan bocor.
3. Satu nomor WhatsApp = satu device di WA-Bot. Menautkan nomor yang sama ke layanan lain secara bersamaan bisa memutus sesi.
4. Bila nomor dibatasi/diblokir WhatsApp, sesi tidak bisa dipulihkan dari WA-Bot — pemulihan mengikuti kebijakan WhatsApp.

---

## 14. Troubleshooting

| Masalah | Kemungkinan penyebab | Solusi |
|---|---|---|
| QR tidak muncul setelah klik Connect | Server sedang mengambil versi WhatsApp terbaru; atau koneksi sempat ditolak server WhatsApp. | Tunggu 10–30 detik. Bila belum muncul, refresh halaman sekali lalu klik Connect lagi. |
| Status macet di "Menghubungkan…" | Percobaan koneksi menggantung / gagal tanpa terdeteksi. | Klik **Batal**, tunggu kembali ke Disconnected, lalu klik **Connect** lagi. Jangan spam klik Connect. |
| Device tiba-tiba Disconnected | Sesi berakhir (mis. perangkat dihapus dari HP, nomor dibatasi, atau HP lama tidak aktif). | Klik **Connect** dan scan QR ulang dari HP. |
| Pesan berstatus Failed | Device tidak terhubung; media tidak diizinkan; file terlalu besar / tipe tidak diizinkan. | Arahkan kursor ke badge Failed untuk melihat alasannya. Pastikan device Connected, aktifkan Izinkan Media, dan periksa ukuran/tipe file. |
| API menjawab `401` | API key salah, atau `sessionId` tidak disertakan. | Salin ulang API key dari Pengaturan device; pastikan `sessionId` (kode 8 karakter di kartu device) ikut dikirim. |
| API menjawab `403` | Media tidak diizinkan untuk sesi itu. | Aktifkan **Izinkan Media** di Pengaturan device. |
| API menjawab `400` | Parameter tidak lengkap. | Pastikan `to` terisi (format JID, Bab 10) dan ada `text` / `media` / file. |
| API menjawab `429` | Rate limit terlampaui. | Kurangi frekuensi request, beri jeda antar request. |
| Webhook tidak masuk ke server saya | Webhook URL kosong / bukan HTTPS / mengarah ke IP privat / server lambat (> 5 detik). | Periksa Webhook URL di Pengaturan device; pastikan endpoint publik, HTTPS, dan merespons < 5 detik. Cek juga pesan masuk tetap tercatat di Activity. |
| Pesan antrean lama tidak terkirim | Device sedang tidak terhubung (antrean hanya diproses untuk device Connected). | Hubungkan device dulu; antrean akan jalan sendiri setelah itu. |
| Tombol "Tambah Device Baru" nonaktif | Kuota device sudah habis (pengguna biasa: 1). | Hapus device yang tidak dipakai, atau minta admin menaikkan batas. |

Bila masalah berlanjut setelah mencoba langkah di atas, hubungi admin dengan menyertakan: **nama device / Session ID, waktu kejadian, dan pesan error yang tampil** (atau screenshot).

---

## 15. FAQ

**Apakah WA-Bot itu API resmi WhatsApp?**
Bukan. WA-Bot memakai WhatsApp Web (Baileys). Fungsinya mirip WhatsApp Web di browser, tapi dikendalikan lewat dashboard/API.

**Apakah pesan saya tersimpan di server?**
Ya — riwayat pesan keluar dan masuk tersimpan di database platform agar bisa dilihat di Messages/Activity dan diteruskan ke webhook. Isi pesan tidak dipakai untuk keperluan lain.

**Apakah device tetap terhubung kalau server restart?**
Ya, selama sesi WhatsApp masih berlaku. Setelah restart, device yang sebelumnya Connected akan terhubung otomatis kembali.

**Bisakah satu nomor dipakai di dua device WA-Bot?**
Tidak. Satu nomor = satu sesi/device. Membuat device kedua dengan nomor yang sama akan mengganggu sesi yang pertama.

**Apa arti status `202` dari API?**
Pesanmu diterima dan masuk antrean — **belum tentu terkirim**. Status akhirnya (`sent`/`failed`) bisa dicek di halaman Messages.

**Bagaimana cara mengganti nomor WhatsApp yang terhubung?**
Hapus device lama (ikon tong sampah), lalu buat device baru dan scan QR dengan nomor yang baru.

**Apakah ada aplikasi HP-nya?**
Tidak. WA-Bot dipakai lewat browser di `https://wa.thehanifz.my.id`. Untuk scan QR tetap memakai aplikasi WhatsApp resmi di HP.

---

## 16. Template pesan sambutan untuk pengguna baru

*Salin dan kirim ke pengguna baru WA-Bot (sesuaikan nama dan tautannya):*

> Halo! Selamat datang di **WA-Bot** — WhatsApp Gateway kami di https://wa.thehanifz.my.id
>
> Cara mulai:
> 1. Login dengan akun Google kamu, lalu terima Syarat & Ketentuan.
> 2. Buka menu **My Devices** → **Tambah Device** → isi nama device.
> 3. Klik **Connect**, lalu scan QR dari WhatsApp di HP kamu (Pengaturan → Perangkat Tertaut).
> 4. Setelah status **Connected**, device siap dipakai. API key dan Webhook URL ada di Pengaturan device (ikon gir).
>
> Panduan lengkap: *(lampirkan file panduan ini)*
> Catatan: pengguna biasa maksimal 1 device. Jaga API key seperti password, dan jangan dipakai untuk spam — nomor bisa diblokir WhatsApp.
>
> Kalau ada kendala, hubungi admin dengan menyertakan nama device dan screenshot errornya.

---

*Dokumen ini dibuat dari kode WA-Bot v4.0.0 per 1 Desember 2026. Bila ada menu atau perilaku yang berubah setelah update, perbarui panduan ini mengikuti perubahan tersebut.*
