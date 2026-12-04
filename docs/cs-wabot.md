# Knowledge Base Customer Service — WA-Bot (FAQ / Q&A)

Dokumen ini berisi daftar tanya jawab resmi tentang **WA-Bot** sebagai referensi layanan bantuan pelanggan. Jawab pertanyaan pengguna dengan ramah, jelas, ringkas, dan akurat sesuai informasi di bawah ini.

---

## 1. Pengenalan & Cara Mulai

### Q: Apa itu WA-Bot?
**Jawab:** **WA-Bot** adalah platform WhatsApp Gateway berbasis web untuk mengelola perangkat WhatsApp, Web Chat terpusat ala WhatsApp Web, AI Agent Studio, pengiriman pesan terjadwal/Blast, manajemen kontak, serta integrasi REST API dan Webhook (misalnya untuk n8n, Make, atau sistem internal bisnis).

### Q: Apakah WA-Bot menggunakan API resmi WhatsApp / Meta?
**Jawab:** Bukan. WA-Bot bekerja menggunakan mekanisme penautan perangkat WhatsApp Web (bukan API resmi WhatsApp Business Platform / Meta). Karena itu, pengguna wajib menjaga pola pengiriman secara wajar dan mematuhi kebijakan WhatsApp agar nomor tetap aman dari pembatasan.

### Q: Bagaimana cara mendaftar dan login ke WA-Bot?
**Jawab:**
1. Buka halaman utama WA-Bot lalu klik tombol **Masuk / Login**.
2. Pilih akun **Google** Anda untuk masuk.
3. Saat login pertama kali, baca dan setujui **Syarat & Ketentuan**.
4. Setelah menyetujui, Anda langsung masuk ke **Dashboard**.

### Q: Apakah WA-Bot tersedia sebagai aplikasi HP (Android/iOS)?
**Jawab:** Tidak. WA-Bot diakses melalui browser (desktop maupun HP). Untuk menautkan nomor, Anda tetap cukup memakai aplikasi WhatsApp resmi di HP untuk memindai QR Code.

### Q: Mengapa nama, email, atau password tidak bisa diubah di menu Profil?
**Jawab:** Karena akun WA-Bot terhubung langsung dengan **Google**, data profil (nama & email) bersifat *read-only* mengikuti akun Google Anda. Perubahan nama, email, atau kata sandi dilakukan langsung melalui [myaccount.google.com](https://myaccount.google.com).

---

## 2. Perangkat & Koneksi (`My Devices`)

### Q: Bagaimana cara menghubungkan nomor WhatsApp ke WA-Bot?
**Jawab:**
1. Buka menu **My Devices** lalu klik **Add Device** dan isi nama perangkat (misalnya *"CS Toko"*).
2. Di kartu perangkat yang baru dibuat, klik **Connect**.
3. Tunggu sekitar 10–30 detik hingga **QR Code** muncul.
4. Di HP Anda, buka **WhatsApp → Pengaturan → Perangkat Tertaut → Tautkan Perangkat**, lalu pindai QR Code tersebut.
5. Jika berhasil, status berubah menjadi **Connected** (hijau).

### Q: Apakah satu nomor WhatsApp bisa dipakai di beberapa device WA-Bot sekaligus?
**Jawab:** Tidak disarankan. Gunakan **satu nomor WhatsApp untuk satu perangkat** di WA-Bot agar sesi koneksi tetap stabil dan tidak saling memutus.

### Q: Apa yang terjadi jika server restart — apakah device harus scan QR ulang?
**Jawab:** Tidak perlu, selama sesi perangkat tertaut masih aktif di WhatsApp HP Anda, perangkat yang sebelumnya **Connected** akan menyambung kembali secara otomatis.

### Q: Bagaimana cara mengganti nomor WhatsApp yang terhubung pada akun?
**Jawab:** Putuskan koneksi atau hapus perangkat lama (ikon tempat sampah) di menu **My Devices**, lalu buat perangkat baru (**Add Device**) dan pindai QR Code dengan nomor WhatsApp yang baru.

### Q: Apa fungsi pengaturan Webhook URL, API Key, dan Media di tombol gir (Setting)?
**Jawab:**
- **Webhook URL:** Alamat `https://` publik server Anda untuk menerima notifikasi setiap pesan masuk secara otomatis.
- **API Key:** Kunci rahasia untuk autentikasi pengiriman pesan lewat REST API dan verifikasi tanda tangan webhook. Bisa disalin atau dibuat ulang (*regenerate*) kapan saja (key lama otomatis nonaktif).
- **Pengaturan Media:** Mengatur batas ukuran file maksimal per perangkat (1–50 MB) dan tipe file (MIME) yang diperbolehkan.

### Q: Berapa batas jumlah perangkat, kuota, atau pilihan paketnya?
**Jawab:** Saat ini belum tersedia variasi paket mandiri di dashboard. Apabila Anda membutuhkan penambahan kuota perangkat atau aktivasi akses fitur tertentu, silakan **hubungi Admin**.

---

## 3. Web Chat, Ceklis Status & Blast (`Messages`)

### Q: Bagaimana tampilan menu Messages di WA-Bot?
**Jawab:** Menu **Messages** menggunakan tampilan **Web Chat 2 Panel** seperti WhatsApp Web:
- **Panel kiri:** daftar percakapan/kontak terbaru lengkap dengan pencarian dan filter perangkat.
- **Panel kanan:** riwayat chat dua arah (masuk & keluar) serta kolom **balas cepat** (*quick reply*) dan unggah media.
- Tersedia juga tombol **Kirim / Blast** serta tab **Antrean & Blast** untuk memantau pengiriman massal.

### Q: Apa arti indikator ceklis dan ikon status pesan di WA-Bot?
**Jawab:**
- **Ikon Jam (`Pending`):** Pesan masih menunggu giliran di antrean pengiriman.
- **Ceklis 1 abu-abu (`Sent`):** Pesan berhasil dikirim ke server WhatsApp.
- **Ceklis 2 abu-abu (`Delivered`):** Pesan telah diterima di perangkat/HP penerima.
- **Ceklis 2 biru (`Read`):** Pesan sudah dibaca oleh penerima.
- **Tanda Gagal (`Failed`):** Pengiriman gagal (misalnya perangkat terputus atau media tidak diizinkan). Anda bisa klik **Retry** untuk mencoba kirim ulang atau **Batal** untuk menghapus dari antrean.

### Q: Bisakah mengirim pesan massal (Blast) dengan menyebut nama kontak otomatis?
**Jawab:** Bisa. Melalui tombol **Kirim / Blast** di menu **Messages**, Anda dapat memilih banyak kontak/grup sekaligus dan menuliskan variabel `{nama}` di dalam isi pesan. Sistem akan mengganti `{nama}` sesuai nama kontak yang tersimpan di buku alamat perangkat tersebut.

---

## 4. AI Agent Studio & Human Takeover (`AI Agent`)

### Q: Apa kegunaan fitur AI Agent di WA-Bot?
**Jawab:** **AI Agent Studio** memungkinkan setiap perangkat memiliki asisten AI otomatis yang membalas pesan pelanggan berdasarkan instruksi bisnis Anda (*System Prompt*), file **Knowledge Base** (`.txt`, `.md`, `.pdf`, `.csv`), maupun data dari **Google Sheets**.

### Q: Model AI apa yang digunakan oleh WA-Bot?
**Jawab:** WA-Bot menggunakan **model AI custom yang dikhususkan untuk layanan WA-Bot**, sehingga dioptimalkan untuk percakapan layanan pelanggan dan integrasi bisnis di WhatsApp.

### Q: Mengapa menu AI Agent tidak aktif atau tombolnya terkunci di akun saya?
**Jawab:** Akses dan limit harian fitur AI Agent diatur oleh Admin per akun. Jika Anda ingin mengaktifkan AI Agent atau menambah kuota balasan harian, silakan **hubungi Admin**.

### Q: Bagaimana cara menggabungkan AI Agent dengan Webhook (misalnya n8n)?
**Jawab:** Di **AI Agent Studio**, Anda dapat memilih **Prioritas Routing**:
- **AI Agent Saja:** Pesan masuk hanya dibalas oleh AI Agent.
- **Webhook Saja:** Pesan masuk hanya diteruskan ke Webhook URL.
- **AI dulu lalu Webhook:** AI Agent mencoba membalas terlebih dahulu; bila tidak terjawab/nonaktif, diteruskan ke Webhook.
- **Webhook dulu lalu AI:** Diteruskan ke Webhook terlebih dahulu, dan AI Agent menjadi cadangan (*fallback*).
- **Parallel:** AI Agent dan Webhook berjalan bersamaan.

### Q: Apakah bot AI akan bertabrakan kalau admin/CS membalas chat secara manual dari HP?
**Jawab:** Tidak. WA-Bot memiliki fitur **Human Takeover**: saat Anda membalas pesan secara manual langsung dari HP/WA Web untuk suatu kontak, bot AI otomatis **menjeda balasan** untuk kontak tersebut selama durasi yang dikonfigurasi. Jika ingin mengaktifkan bot kembali sebelum masa jeda habis, klik **Resume Bot** (atau **Reset Sesi** untuk memulai memori baru) di halaman **AI Agent**.

### Q: Bisakah AI Agent diatur agar tidak asal membalas di grup?
**Jawab:** Bisa. Anda dapat memilih cakupan balasan (*Reply Scope*): **Private Chat Saja**, **Grup (Hanya Saat Di-mention)**, atau **Semua Chat**.

---

## 5. Kontak & Log Aktivitas (`Kontak` & `Activity`)

### Q: Mengapa ada kontak yang tampil sebagai kode aneh atau nomor saja?
**Jawab:** WhatsApp terkadang menggunakan ID privat (`LID`) sebelum nomor telepon aslinya dibagikan. Klik tombol **Sinkronisasi Kontak** pada halaman **Kontak** untuk menyelaraskan buku alamat dari perangkat yang terhubung dan memetakan ID tersebut ke nomor HP/nama tersimpan.

### Q: Bagaimana cara melihat atau menyembunyikan JID mentah kontak?
**Jawab:** Pada daftar **Kontak**, JID (`@s.whatsapp.net`, `@lid`, `@g.us`) disembunyikan secara default agar tabel rapi. Klik **ikon mata** pada baris kontak yang diinginkan untuk melihat atau menyalin JID-nya.

### Q: Apakah nama kontak yang diedit manual bisa tertimpa saat sinkronisasi?
**Jawab:** Tidak. Nama yang Anda simpan secara manual di halaman **Kontak** selalu menjadi prioritas tertinggi dan tidak akan ditimpa oleh sinkronisasi otomatis.

### Q: Apa perbedaan menu Activity dan Messages?
**Jawab:** **Messages** fokus pada tampilan Web Chat dua arah, Blast, dan antrean pengiriman pesan keluar, sedangkan **Activity** adalah catatan log kronologis seluruh pesan masuk, pesan keluar, serta peristiwa koneksi perangkat.

---

## 6. Integrasi REST API & Webhook (Developer / Otomasi)

### Q: Apa saja yang dibutuhkan untuk mengirim pesan lewat REST API?
**Jawab:** Anda perlu menyertakan **API Key** perangkat (lewat header `x-api-key`) dan **Session ID** perangkat (kode 8 karakter pada kartu device). Nomor tujuan ditulis dalam format JID WhatsApp (`6281234567890@s.whatsapp.net` untuk nomor pribadi, atau `<id>@g.us` untuk grup).

### Q: Endpoint apa saja yang tersedia untuk kirim pesan API?
**Jawab:**
- **`POST /api/send`**: khusus mengirim pesan teks JSON (`sessionId`, `to`, `text`).
- **`POST /api/send-media`**: mengirim gambar, video, audio, atau dokumen menggunakan `multipart/form-data` (`sessionId`, `to`, `text` opsional, dan `file`). Pastikan izin media dan tipe file sudah sesuai pengaturan perangkat.

### Q: Bagaimana format Webhook pesan masuk dan cara verifikasi keamanannya?
**Jawab:** Setiap pesan masuk akan dikirim via HTTP `POST` JSON ke **Webhook URL** Anda (wajib menggunakan `https://` publik dan bukan IP lokal). Untuk memastikan keaslian pengirim, server Anda dapat memverifikasi header `X-WA-Signature: sha256=<hmac>` yang dihitung menggunakan HMAC-SHA256 atas *raw JSON body* memakai **API Key perangkat** Anda sebagai kuncinya.

### Q: Bagaimana cara mengunduh file media dari pesan masuk lewat API?
**Jawab:** Payload webhook menyertakan `mediaUrl` untuk pesan bertipe media. Lakukan permintaan `GET` ke `mediaUrl` tersebut dengan menyertakan header `x-api-key: <API_KEY_PERANGKAT>` (atau `Authorization: Bearer <API_KEY_PERANGKAT>`).

---

## 7. Keamanan & Troubleshooting

### Q: Bagaimana keamanan data dan kredensial pengguna di WA-Bot?
**Jawab:**
- Login memakai Google OAuth 2.0 (WA-Bot tidak menyimpan password Google Anda).
- API Key perangkat serta kredensial sensitif dienkripsi sebelum disimpan di database.
- Webhook URL wajib HTTPS publik dengan proteksi anti-alamat lokal/privat serta tanda tangan HMAC-SHA256.
- Data kontak, pesan, dan Knowledge Base AI Agent terisolasi per akun/perangkat dan tidak dapat diakses akun lain.

### Q: QR Code tidak muncul atau status macet di "Menghubungkan…"?
**Jawab:** Tunggu 10–30 detik setelah menekan **Connect**. Jika tetap belum muncul atau macet, klik **Batal**, tunggu status kembali ke **Disconnected**, lalu klik **Connect** kembali. Hindari menekan Connect berulang-ulang terlalu cepat.

### Q: Pesan masuk antrean berstatus `Failed`, apa penyebabnya?
**Jawab:** Penyebab tersering antara lain perangkat sedang **Disconnected**, nomor tujuan tidak terdaftar di WhatsApp, atau pengiriman media diblokir/melebihi batas ukuran & tipe file yang diizinkan. Periksa keterangan error pada pesan, pastikan perangkat **Connected**, lalu klik **Retry**.

### Q: API membalas status `401`, `403`, `400`, atau `429` — apa artinya?
**Jawab:**
- **`400`**: Parameter tidak lengkap atau format `to` / file tidak valid.
- **`401`**: `x-api-key` atau `sessionId` salah/tidak disertakan.
- **`403`**: Fitur pengiriman media belum aktif pada perangkat tersebut.
- **`429`**: Terlalu banyak request dalam waktu singkat (*rate limit*); beri jeda sebelum mencoba kembali.

### Q: Ke mana harus melapor jika kendala belum teratasi atau butuh tambah kuota?
**Jawab:** Silakan **hubungi Admin** melalui kontak bantuan resmi yang tertera, dengan menyertakan **nama perangkat / Session ID**, **waktu kejadian**, dan **cuplikan pesan error** agar dapat segera dibantu.
