# Panduan Pengguna WA-Bot

**WA-Bot** adalah platform WhatsApp Gateway multi-device berbasis web untuk mengelola sesi WhatsApp, Web Chat terpusat, AI Agent Studio, pengiriman pesan terjadwal/blast, serta integrasi REST API dan Webhook.

> **Catatan Penting:** WA-Bot menggunakan mekanisme WhatsApp Web (bukan API resmi Meta/WhatsApp Business Platform). Gunakan secara wajar dan patuhi ketentuan WhatsApp agar nomor Anda tetap aman dari pembatasan.

---

## 1. Mulai Cepat (Quick Start)

Ikuti 4 langkah singkat ini untuk mulai memakai WA-Bot:

1. Klik **Masuk** di halaman utama dan login menggunakan akun **Google** Anda.
2. Pada login pertama, baca dan setujui **Syarat & Ketentuan**.
3. Buka menu **My Devices** → klik **Add Device** → beri nama perangkat Anda (misalnya *"CS Toko"*).
4. Di kartu perangkat, klik **Connect**, tunggu beberapa detik hingga **QR Code** muncul, lalu pindai dari aplikasi WhatsApp di HP (**Pengaturan → Perangkat Tertaut → Tautkan Perangkat**).

Setelah status berubah menjadi **Connected** (hijau), perangkat siap dipakai untuk Web Chat, AI Agent, maupun API.

---

## 2. Mengelola Perangkat (`My Devices`)

Setiap perangkat mewakili satu nomor WhatsApp aktif. Satu nomor hanya boleh ditautkan ke satu perangkat agar sesi tidak saling memutus.

| Status | Keterangan | Aksi yang Tersedia |
|---|---|---|
| **Disconnected** | Perangkat belum terhubung. | Klik **Connect** (atau **Reconnect** jika pernah terhubung sebelumnya). |
| **Menghubungkan…** | Sedang menyambungkan sesi ke WhatsApp. | Klik **Batal** bila proses terlalu lama. |
| **QR siap** | QR Code siap dipindai dari HP. | Pindai QR atau klik **Batal** untuk membatalkan. |
| **Connected** | Perangkat aktif dan siap kirim/terima pesan. | Buka **AI Agent**, **Setting** (ikon gir), **Disconnect**, atau hapus perangkat. |

### Pengaturan Webhook, API Key & Media

Klik ikon **Setting (gir)** pada kartu perangkat untuk mengatur:

- **Webhook URL:** Alamat endpoint `https://` publik Anda (misalnya n8n, Make, atau backend aplikasi) untuk menerima event pesan masuk. Biarkan kosong jika tidak menggunakan webhook.
- **API Key:** Kunci rahasia untuk mengakses REST API dan memverifikasi tanda tangan webhook. Anda dapat menyalin atau membuat ulang (*regenerate*) key kapan saja; key lama langsung tidak berlaku setelah diganti.
- **Pengaturan Media:** Batas ukuran file upload per perangkat (1–50 MB) dan daftar tipe MIME yang diizinkan saat mengirim atau menerima media. *(Aktif/nonaktif izin media perangkat mengikuti kebijakan akun Anda.)*

---

## 3. Web Chat, Indikator Ceklis & Blast (`Messages`)

Menu **Messages** hadir dengan tampilan **Chat 2 Panel** bergaya WhatsApp Web sekaligus halaman **Antrean & Blast**:

- **Panel Kiri (Daftar Percakapan):** Menampilkan kontak dan grup yang pernah berinteraksi, dilengkapi kolom pencarian serta filter per perangkat.
- **Panel Kanan (Riwayat & Balas Cepat):** Menampilkan pesan masuk dan keluar dua arah secara real-time, lengkap dengan kolom balas cepat (*quick reply*) dan unggah lampiran.
- **Indikator Status Pesan (Ceklis):**
  - ⏱️ **Jam (`pending`):** Pesan berada di antrean pengiriman.
  - ✓ **Ceklis 1 abu-abu (`sent`):** Pesan diterima oleh server WhatsApp.
  - ✓✓ **Ceklis 2 abu-abu (`delivered`):** Pesan telah sampai ke perangkat penerima.
  - ✓✓ **Ceklis 2 biru (`read`):** Pesan sudah dibaca oleh penerima.
  - ⚠️ **Failed:** Pengiriman gagal — tersedia tombol **Retry** (coba kirim ulang) atau **Batal** (hapus dari antrean).
- **Kirim / Blast Pesan:** Klik **Kirim / Blast** untuk mengirim ke satu atau banyak kontak/grup sekaligus. Anda dapat menyisipkan variabel `{nama}` yang otomatis diganti dengan nama kontak tersimpan, serta mengirim media sesuai tipe dan batas ukuran perangkat.
- **Tab Antrean & Blast:** Memantau seluruh pesan terjadwal beserta filter status (`Pending`, `Sent`, `Failed`) dan detail pesan.

---

## 4. AI Agent Studio & Human Takeover (`AI Agent`)

Jika fitur AI Agent aktif pada akun Anda, klik menu **AI Agent** (atau ikon robot pada kartu perangkat) untuk mengonfigurasi asisten otomatis per perangkat:

- **Provider & Instruksi (System Prompt):** Hubungkan provider LLM yang didukung dan tuliskan peran, gaya bahasa, serta aturan jawaban asisten.
- **Knowledge Base & Google Sheets:** Unggah dokumen pendukung (PDF/DOCX/TXT/Markdown), URL sumber, atau integrasikan Google Sheets agar jawaban AI akurat sesuai data bisnis Anda.
- **Prioritas Routing (AI Agent vs Webhook):** Atur alur pemrosesan setiap pesan masuk:
  - **AI Agent Saja:** Hanya dijawab oleh AI Agent.
  - **Webhook Saja:** Hanya diteruskan ke Webhook URL Anda.
  - **AI dulu lalu Webhook:** Dijawab AI Agent terlebih dahulu, lalu diteruskan ke webhook.
  - **Webhook dulu lalu AI:** Diteruskan ke webhook terlebih dahulu, lalu diproses AI Agent.
- **Cakupan Balasan & Human Takeover:** Anda dapat membatasi AI agar aktif hanya di chat pribadi atau saat di-mention di grup. Saat Anda membalas pesan secara manual dari HP, bot otomatis menjeda balasan (*Human Takeover*) untuk kontak tersebut hingga Anda menekan **Resume Bot** atau **Reset Sesi** di halaman AI Agent Studio.

---

## 5. Buku Alamat & Sinkronisasi Kontak (`Kontak`)

Menu **Kontak** menyimpan daftar nomor, LID (*Linked ID* privat WhatsApp), dan grup secara terpisah per perangkat:

- **Tampilkan / Sembunyikan JID:** Identitas teknis JID (`@s.whatsapp.net`, `@lid`, `@g.us`) disembunyikan secara default agar daftar tetap rapi. Klik ikon **mata** di baris kontak jika ingin melihat atau menyalin JID-nya.
- **Sinkronisasi Kontak:** Klik tombol **Sinkronisasi Kontak** untuk menyelaraskan buku alamat dari perangkat WhatsApp yang terhubung dan memetakan kontak LID ke nomor telepon aslinya.
- **Tambah & Ubah Nama Manual:** Nama yang Anda simpan secara manual akan selalu dipertahankan sebagai prioritas utama pada daftar chat, Activity, dan variabel `{nama}` saat Blast.

---

## 6. Log Aktivitas & Profil (`Activity` & `Profil`)

- **Activity:** Feed kronologis gabungan yang mencatat pesan masuk, pesan keluar, serta peristiwa koneksi perangkat (`Connected`, `Connecting`, `Disconnected`).
- **Profil:** Menampilkan ringkasan informasi akun dan kuota Anda. Karena login menggunakan Google, perubahan nama tampilan, email, dan kata sandi dikelola langsung melalui [myaccount.google.com](https://myaccount.google.com).

---

## 7. Integrasi REST API & Webhook

Bagian ini ditujukan bagi pengembang atau pengguna otomasi (seperti n8n, Make, atau backend aplikasi).

### Autentikasi API

Setiap permintaan API wajib menyertakan:

- Header `x-api-key: <API_KEY_PERANGKAT>` (atau `apiKey` pada body JSON / multipart)
- Parameter `sessionId` (kode 8 karakter yang terlihat pada kartu perangkat Anda)

### Format Nomor Tujuan (`to`)

- **Nomor pribadi:** format internasional tanpa `+` diakhiri `@s.whatsapp.net` (contoh: `6281234567890@s.whatsapp.net`).
- **Grup WhatsApp:** JID grup berakhiran `@g.us` (contoh: `120363000111222333@g.us`).

### Kirim Pesan Teks — `POST /api/send`

Endpoint `/api/send` khusus untuk mengirim pesan teks JSON:

```bash
curl -X POST https://DOMAIN_ANDA/api/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: API_KEY_PERANGKAT" \
  -d '{
    "sessionId": "SESSION_ID_PERANGKAT",
    "to": "6281234567890@s.whatsapp.net",
    "text": "Halo! Pesanan Anda sedang diproses."
  }'
```

Respons sukses (`202 Accepted`):

```json
{ "message": "Pesan telah diterima dan ditambahkan ke antrian." }
```

### Kirim Media — `POST /api/send-media`

Gunakan `multipart/form-data` untuk mengirim gambar, video, audio, atau dokumen (pastikan izin media perangkat aktif dan tipe file sesuai):

```bash
curl -X POST https://DOMAIN_ANDA/api/send-media \
  -H "x-api-key: API_KEY_PERANGKAT" \
  -F "sessionId=SESSION_ID_PERANGKAT" \
  -F "to=6281234567890@s.whatsapp.net" \
  -F "text=Katalog produk terbaru" \
  -F "file=@/path/katalog.pdf"
```

### Kode Respons API

| Kode | Arti | Tindakan |
|---|---|---|
| `202` | Pesan masuk antrean pengiriman. | Pantau status terkirim/gagal di menu **Messages**. |
| `400` | Parameter tidak lengkap atau format salah. | Pastikan `to`, `sessionId`, dan `text`/`file` terisi benar. |
| `401` | API Key atau `sessionId` tidak valid. | Periksa kembali API Key & Session ID di pengaturan perangkat. |
| `403` | Pengiriman media belum diaktifkan pada perangkat. | Pastikan izin media perangkat aktif. |
| `429` | Melebihi batas kecepatan request (*rate limit*). | Beri jeda antar request sebelum mencoba ulang. |

### Menerima Pesan Masuk via Webhook

Jika **Webhook URL** diisi, setiap pesan masuk akan dikirim melalui HTTP `POST` JSON ke endpoint Anda:

```json
{
  "sessionId": "SESSION_ID_PERANGKAT",
  "type": "message.incoming",
  "timestamp": "2026-12-03T10:00:00.000Z",
  "data": {
    "from": "6281234567890@s.whatsapp.net",
    "to": "6289876543210@s.whatsapp.net",
    "content": "Halo, apakah stok masih tersedia?",
    "type": "text",
    "mediaUrl": null,
    "timestamp": "2026-12-03T10:00:00.000Z"
  }
}
```

- **Keamanan & Verifikasi:** Webhook URL wajib menggunakan `https://` publik. Setiap payload ditandatangani dengan HMAC-SHA256 pada header `X-WA-Signature: sha256=<hmac>` menggunakan **API Key perangkat** Anda sebagai kunci verifikasi.
- **Timeout & Retry:** Server menunggu respons maksimal 5 detik dengan maksimal 2 kali percobaan pengiriman.
- **Mengunduh Media Pesan Masuk:** Jika `mediaUrl` terisi, unduh file melalui endpoint tersebut dengan menyertakan header `x-api-key: <API_KEY_PERANGKAT>` (atau `Authorization: Bearer <API_KEY_PERANGKAT>`).

---

## 8. Troubleshooting & FAQ

| Kendala / Pertanyaan | Penyebab & Solusi |
|---|---|
| **QR Code belum muncul setelah klik Connect** | Tunggu 10–30 detik. Jika belum tampil, klik **Batal** lalu coba klik **Connect** sekali lagi. |
| **Device tiba-tiba Disconnected** | Sesi terputus dari HP atau nomor ditautkan ke sesi web lain secara bersamaan. Klik **Reconnect** dan pindai QR ulang. |
| **Pesan berstatus Failed di antrean** | Periksa apakah perangkat masih **Connected**, pastikan tipe & ukuran file sesuai, lalu klik **Retry** setelah masalah teratasi. |
| **Webhook tidak masuk ke server tujuan** | Pastikan Webhook URL memakai `https://` publik, tidak mengarah ke alamat lokal, dan endpoint merespons di bawah 5 detik. |
| **AI Agent berhenti membalas satu kontak** | Bot otomatis jeda (*Human Takeover*) saat Anda membalas manual dari HP. Buka **AI Agent** dan klik **Resume Bot** bila ingin mengaktifkan lagi. |
| **Apakah satu nomor bisa dipakai di dua device sekaligus?** | Tidak disarankan — satu nomor WhatsApp untuk satu device agar koneksi tetap stabil. |
| **Bagaimana cara mengganti nomor WhatsApp yang terhubung?** | Putuskan dan hapus perangkat lama, lalu tambahkan perangkat baru dan pindai QR menggunakan nomor yang baru. |
