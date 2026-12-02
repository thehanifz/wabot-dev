// services/lid-refresh.service.js — job latar pemetaan LID -> nomor HP.
//
// Sebagian LID belum punya nomor HP sehingga tampil sebagai nama notify / kode
// mentah, bukan nama buku alamat. Job ini memetakan LID-LID tersebut lewat
// REVERSE LOOKUP: tanyakan `sock.onWhatsApp` untuk nomor-nomor HP yang SUDAH
// dikenal (dari tabel Contacts), lalu cocokkan LID yang dikembalikan server
// dengan LID-LID yang belum punya nomor. Sekali ketemu, nomor ditulis ke
// baris LID dan nama buku alamat diterapkan (applyPhoneBookName).
//
// KENAPA TERBALIK: WhatsApp USync HANYA memetakan nomor HP -> LID (protokol
// `lid` di onWhatsApp — lihat Baileys lib/Socket/chats.js `onWhatsApp`).
// Query USync dengan JID @lid selalu kembali kosong; v1 job ini memakai arah
// itu dan terbukti live 2 Des 2026: 4/4 LID gagal tanpa error apa pun.
//
// Batasan: hanya LID tanpa phone (maks. 20 per jalan), hanya nomor yang sudah
// dikenal (maks. 2000 nomor = 20 batch @ 100), berhenti begitu semua target
// ketemu, jeda antar batch. Tidak pernah menyentuh entri manual. Tidak pernah
// throw ke pemanggil (kegagalan per LID dicatat di log + dihitung di ringkasan).
//
// Dipicu dua cara:
//   (a) otomatis sekali setelah socket akun terhubung (scheduleLidRefreshAfterConnect),
//   (b) on-demand lewat tombol "Perbarui nama" di halaman Kontak.
'use strict';

const { Op } = require('sequelize');
const { Contact } = require('../models');
const { upsertContact, applyPhoneBookName, phoneFromJid } = require('./contact.service');
const logger = require('../config/logger');

const DEFAULT_LIMIT = 20; // maks. LID tanpa phone per jalan
const DEFAULT_DELAY_MS = 500; // jeda antar batch onWhatsApp
const ONWHATSAPP_BATCH = 100; // nomor per panggilan onWhatsApp
const MAX_BATCHES = 20; // maks. 2000 nomor dikenal per jalan
const CONNECT_DELAY_MS = 5000; // jeda setelah socket terhubung (biarkan sinkronisasi awal mendarat)
const CONNECT_COOLDOWN_MS = 10 * 60 * 1000; // maks. 1x/10 menit per akun (otomatis)

const runningAccounts = new Set(); // accountId yang job-nya sedang jalan
const lastAutoRunAt = new Map(); // accountId -> timestamp ms

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Digit saja dari JID/nomor — untuk membandingkan LID <-> nomor lintas format
// (server bisa mengembalikan LID sebagai JID penuh atau digit mentah).
const digitsOf = (value) => String(value || '').split('@')[0].replace(/\D/g, '');

// Tanya onWhatsApp untuk nomor-nomor yang sudah dikenal; kembalikan
// Map digit-LID -> nomor HP (hanya untuk LID target). Berhenti lebih awal
// bila semua target sudah ketemu.
const buildLidToPhoneMap = async (sock, userId, targetDigits, delayMs) => {
  const lidToPhone = new Map();
  if (typeof sock.onWhatsApp !== 'function') {
    logger.warn('[lid-refresh] sock.onWhatsApp tidak tersedia — lewati reverse lookup.');
    return lidToPhone;
  }
  const known = await Contact.findAll({
    where: { userId, type: 'contact', phone: { [Op.not]: null } },
    attributes: ['phone'],
    order: [['lastSeenAt', 'DESC NULLS LAST']],
    limit: ONWHATSAPP_BATCH * MAX_BATCHES,
  });
  const phones = [...new Set(known.map((c) => String(c.phone)).filter(Boolean))];
  for (let i = 0; i < phones.length && lidToPhone.size < targetDigits.size; i += ONWHATSAPP_BATCH) {
    const batch = phones.slice(i, i + ONWHATSAPP_BATCH).map((p) => `${p}@s.whatsapp.net`);
    let results = [];
    try {
      results = await sock.onWhatsApp(...batch);
    } catch (err) {
      logger.warn(`[lid-refresh] onWhatsApp batch ${i / ONWHATSAPP_BATCH + 1} gagal: ${err.message}`);
      continue;
    }
    for (const entry of Array.isArray(results) ? results : []) {
      const lidDigits = digitsOf(entry && entry.lid);
      if (!lidDigits || !targetDigits.has(lidDigits)) continue;
      const phone = phoneFromJid(entry.jid) || digitsOf(entry.jid);
      if (phone) lidToPhone.set(lidDigits, phone);
    }
    if (lidToPhone.size < targetDigits.size && delayMs > 0 && i + ONWHATSAPP_BATCH < phones.length) {
      await sleep(delayMs);
    }
  }
  return lidToPhone;
};

// Petakan LID tanpa nomor HP milik satu user.
// Mengembalikan ringkasan { checked, mapped, named, failed, remaining }.
// - checked: LID yang diproses pada jalan ini
// - mapped: LID yang berhasil ketemu nomor HP-nya
// - named: LID yang namanya diganti memakai nama buku alamat (subset mapped)
// - failed: LID yang tidak ketemu nomor HP-nya di reverse lookup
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
  summary.checked = targets.length;
  if (targets.length === 0) {
    summary.remaining = await Contact.count({
      where: { userId, type: 'contact', phone: { [Op.is]: null }, jid: { [Op.like]: '%@lid' } },
    });
    return summary;
  }

  const targetDigits = new Set(targets.map((t) => digitsOf(t.jid)));
  const lidToPhone = await buildLidToPhoneMap(sock, userId, targetDigits, delayMs);

  for (const target of targets) {
    const phone = lidToPhone.get(digitsOf(target.jid));
    if (!phone) {
      summary.failed += 1;
      continue;
    }
    try {
      await upsertContact({ userId, jid: target.jid, phone, source: 'usync' });
      summary.mapped += 1;
      const bookName = await applyPhoneBookName(userId, target.jid, phone);
      if (bookName) summary.named += 1;
    } catch (err) {
      summary.failed += 1;
      logger.warn(`[lid-refresh] gagal memetakan ${target.jid} (akun ${accountId}): ${err.message}`);
    }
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
