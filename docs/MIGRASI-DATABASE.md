# Migrasi Database (Sequelize CLI + Umzug)

Dokumen ini menjelaskan cara kerja migrasi database di WA-Bot.

## Ringkasan

- **Tool:** `sequelize-cli` (dijalankan manual) + `umzug` (auto-run saat boot).
- **Folder migrasi:** `migrations/`
- **Pelacakan:** tabel `SequelizeMeta` di database — mencatat migrasi yang sudah jalan. CLI dan auto-run boot memakai tabel yang sama, jadi keduanya konsisten.
- **Satu-satunya sumber kebenaran skema adalah migrasi.** `sequelize.sync({ alter: true })` sudah **dihapus** dari `server.js` dan tidak boleh dipakai lagi.

## Baseline (penting)

Tabel yang sudah ada di database sebelum sistem migrasi ini (Users, WhatsAppAccounts, Messages, OutgoingMessages, Sessions, Settings, dsb.) dibuat dulu oleh `sequelize.sync`. Tabel-tabel itu **tidak dibuatkan migrasi pembuatan ulang** — migrasi hanya untuk perubahan skema **baru** (tabel baru, kolom baru, index baru, dsb.).

Konsekuensi: database baru yang kosong (fresh install) belum bisa dibuat hanya dari migrasi. Bila suatu saat dibutuhkan, buat migrasi baseline yang membuat semua tabel dari nol — sampai saat itu, instalasi baru tetap mengandalkan database yang sudah ada.

## Perintah

```bash
# Menjalankan migrasi yang tertunda (di server / lokal)
npm run db:migrate

# Melihat status migrasi (sudah jalan / tertunda)
npm run db:migrate:status

# Membatalkan migrasi terakhir (undo satu langkah)
npm run db:migrate:undo
```

Saat server boot (`node server.js` / PM2 restart), migrasi tertunda **dijalankan otomatis** lewat `services/migration.service.js` (Umzug programmatic) setelah database siap, sebelum `sessionStore.sync()` dan sebelum Baileys diinisialisasi. Log-nya muncul dengan prefix `[migrasi]`.

## Membuat migrasi baru

```bash
# Buat file migrasi kosong (nama otomatis pakai timestamp)
npx sequelize-cli migration:generate --name tambah-kolom-xyz

# Edit file hasil generate di migrations/, lalu:
npm run db:migrate        # jalankan
npm run db:migrate:status # pastikan tercatat di SequelizeMeta
```

Format file migrasi (gaya sequelize-cli):

```js
'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('Messages', 'kolomBaru', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('Messages', 'kolomBaru');
  },
};
```

Aturan:

1. **Setiap `up` wajib punya `down`** yang membatalkan perubahannya dengan benar.
2. **Jangan edit migrasi yang sudah jalan di production** (sudah tercatat di `SequelizeMeta`). Bila salah, buat migrasi perbaikan baru.
3. **Jangan hapus file migrasi lama** — riwayat di `SequelizeMeta` merujuk ke nama file-nya.
4. Tambahkan kolom baru sebagai `allowNull: true` (atau dengan `defaultValue`) supaya baris lama tidak gagal.
5. Setelah membuat migrasi, perbarui juga file model di `models/` supaya definisi model cocok dengan skema database.
6. Uji `npm run db:migrate` + `npm run db:migrate:undo` + `npm run db:migrate` sekali lagi di database percobaan sebelum push ke production.

## Troubleshooting

| Masalah | Penyebab / solusi |
|---|---|
| `db:migrate` gagal: tabel sudah ada | Migrasi dijalankan dua kali / tabel dibuat manual dulu. Cek `npm run db:migrate:status`; bila migrasi sudah tercatat tapi tabel dibuat di luar migrasi, hapus tabelnya lalu jalankan ulang, atau tandai migrasi sebagai sudah jalan secara manual. |
| `SequelizeMeta` tidak ditemukan | Normal di database lama — tabel dibuat otomatis saat migrasi pertama jalan. |
| Boot gagal di `[migrasi]` | Baca error-nya: biasanya kredensial DB (cek `.env`) atau migrasi yang salah. Server tidak lanjut sebelum migrasi sukses — ini disengaja, supaya skema tidak setengah jalan. |
| Model tidak cocok dengan tabel | Perbarui file model di `models/` agar sama dengan migrasi terakhir. |
