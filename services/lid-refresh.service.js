// services/lid-refresh.service.js — job latar pemetaan LID -> nomor HP.
//
// Sebagian LID belum punya nomor HP sehingga tampil sebagai nama notify / kode
// mentah, bukan nama buku alamat. Job ini memetakan LID-LID tersebut lewat
// USync (bounded: maks. 20 per jalan, jeda antar query), lalu menerapkan nama
// buku alamat dari baris PN bila ada (lihat applyPhoneBookName).
//
// Dipicu dua cara:
//   (a) otomatis sekali setelah socket akun terhubung (scheduleLidRefreshAfterConnect),
//   (b) on-demand lewat tombol "Perbarui nama" di halaman Kontak.
// Tidak pernah menyentuh entri manual. Tidak pernah throw ke pemanggil
// (kegagalan per LID dicatat di log + dihitung di ringkasan).
'use strict';

const { Op } = require('sequelize');
const { Contact } = require('../models');
const { tryResolveLidPhone } = require('./contact-resolver');
const { applyPhoneBookName } = require('./contact.service');
const logger = require('../config/logger');

const DEFAULT_LIMIT = 20;
const DEFAULT_DELAY_MS = 500;
const CONNECT_DELAY_MS = 5000; // jeda setelah socket terhubung (biarkan sinkronisasi awal mendarat)
const CONNECT_COOLDOWN_MS = 10 * 60 * 1000; // maks. 1x/10 menit per akun (otomatis)

const runningAccounts = new Set(); // accountId yang job-nya sedang jalan
const lastAutoRunAt = new Map(); // accountId -> timestamp ms

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Petakan LID tanpa nomor HP milik satu user.
// Mengembalikan ringkasan { checked, mapped, named, failed, remaining }.
// - checked: LID yang diproses pada jalan ini
// - mapped: LID yang berhasil ketemu nomor HP-nya
// - named: LID yang namanya diganti memakai nama buku alamat (subset mapped)
// - failed: LID yang USync-nya tidak mengembalikan nomor HP
// - remaining: LID milik user yang masih tanpa nomor HP setelah jalan ini
const refreshUnmappedLids = async ({ userId, accountId, sock, limit = DEFAULT_LIMIT, delayMs = DEFAULT_DELAY_MS } = {}) => {
  const summary = { checked: 0, mapped: 0, named: 0, failed: 0, remaining: 0, skippedNoSocket: false };
  if (!userId) return summary;
  if (!sock || !sock.ws || !sock.ws.isOpen) {
    summary.skippedNoSocket = true;
    return summary;
  }

  const targets = await Contact.findAll({
    where: {
      userId,
      type: 'contact',
      phone: { [Op.is]: null },
      jid: { [Op.like]: '%@lid' },
      source: { [Op.ne]: 'manual' },
    },
    order: [['lastSeenAt', 'DESC NULLS LAST']],
    limit: Math.max(0, limit),
  });

  for (const target of targets) {
    summary.checked += 1;
    try {
      const phone = await tryResolveLidPhone(sock, target.jid, userId);
      if (phone) {
        summary.mapped += 1;
        const bookName = await applyPhoneBookName(userId, target.jid, phone);
        if (bookName) summary.named += 1;
      } else {
        summary.failed += 1;
      }
    } catch (err) {
      summary.failed += 1;
      logger.warn(`[lid-refresh] gagal memetakan ${target.jid} (akun ${accountId}): ${err.message}`);
    }
    if (delayMs > 0) await sleep(delayMs);
  }

  summary.remaining = await Contact.count({
    where: { userId, type: 'contact', phone: { [Op.is]: null }, jid: { [Op.like]: '%@lid' } },
  });
  return summary;
};

// Jadwalkan satu jalan job setelah socket terhubung (fire-and-forget).
// Ada cooldown per akun + guard agar tidak jalan dua kali bersamaan.
const scheduleLidRefreshAfterConnect = ({ userId, accountId, sock, delayMs = CONNECT_DELAY_MS } = {}) => {
  if (!userId || !accountId || !sock) return;
  const key = String(accountId);
  const now = Date.now();
  if (now - (lastAutoRunAt.get(key) || 0) < CONNECT_COOLDOWN_MS) return;
  if (runningAccounts.has(key)) return;
  const timer = setTimeout(() => {
    if (runningAccounts.has(key)) return;
    runningAccounts.add(key);
    lastAutoRunAt.set(key, Date.now());
    refreshUnmappedLids({ userId, accountId, sock })
      .then((s) => logger.info(`[lid-refresh] akun ${accountId}: dicek=${s.checked} terpetakan=${s.mapped} bernama=${s.named} gagal=${s.failed} sisa=${s.remaining}`))
      .catch((err) => logger.warn(`[lid-refresh] akun ${accountId} gagal: ${err.message}`))
      .finally(() => runningAccounts.delete(key));
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
};

module.exports = { refreshUnmappedLids, scheduleLidRefreshAfterConnect, DEFAULT_LIMIT };
