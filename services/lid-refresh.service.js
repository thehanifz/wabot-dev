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
const lastAppStateSyncAt = new Map(); // accountId -> timestamp ms
const failedLidCooldown = new Map(); // `${userId}:${jid}` -> timestamp ms
const FAILED_LID_TTL_MS = 6 * 60 * 60 * 1000; // lewati LID yang gagal 6 jam agar sisa LID lain terproses

// Sinkronkan App State kontak ('critical_unblock_low') bila user belum punya
// kontak bernama dari buku alamat atau nomor HP sama sekali (mis. sesi lama
// yang terhubung sebelum syncFullHistory diaktifkan).
const ensureInitialContactSync = async ({ userId, accountId, sock, force = false } = {}) => {
  if (!userId || !accountId || !sock || !sock.ws?.isOpen || typeof sock.resyncAppState !== 'function') {
    return false;
  }
  const key = String(accountId);
  const now = Date.now();
  if (!force && now - (lastAppStateSyncAt.get(key) || 0) < CONNECT_COOLDOWN_MS) {
    return false;
  }
  try {
    const knownPhoneCount = await Contact.count({
      where: { accountId, type: 'contact', phone: { [Op.not]: null } },
    });
    if (!force && knownPhoneCount > 0) {
      return false;
    }
    lastAppStateSyncAt.set(key, now);
    logger.info(`[kontak] Memicu resyncAppState(critical_unblock_low) untuk akun ${accountId} (userId=${userId}, knownPhones=${knownPhoneCount})...`);
    try {
      await sock.resyncAppState(['critical_unblock_low'], false);
    } finally {
      if (typeof sock.ev?.flush === 'function') {
        sock.ev.flush();
      }
    }
    return true;
  } catch (err) {
    logger.warn(`[kontak] resyncAppState akun ${accountId} gagal: ${err.message}`);
    return false;
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const digitsOf = (value) => String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');

const buildLidToPhoneMap = async (sock, accountId, targetDigits, delayMs) => {
  const lidToPhone = new Map();
  if (typeof sock.onWhatsApp !== 'function') {
    logger.warn('[lid-refresh] sock.onWhatsApp tidak tersedia — lewati reverse lookup.');
    return lidToPhone;
  }
  const known = await Contact.findAll({
    where: { accountId, type: 'contact', phone: { [Op.not]: null } },
    attributes: ['phone'],
    order: [['lastSeenAt', 'DESC NULLS LAST']],
    limit: ONWHATSAPP_BATCH * MAX_BATCHES,
  });
  const phones = [...new Set(known.map((c) => String(c.phone)).filter(Boolean))];
  for (let i = 0; i < phones.length && lidToPhone.size < targetDigits.size; i += ONWHATSAPP_BATCH) {
    if (!sock.ws || !sock.ws.isOpen) {
      logger.warn('[lid-refresh] Socket terputus di tengah batch reverse lookup.');
      break;
    }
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

// Petakan LID tanpa nomor HP milik satu device.
const refreshUnmappedLids = async ({ userId, accountId, sock, limit = DEFAULT_LIMIT, delayMs = DEFAULT_DELAY_MS } = {}) => {
  const summary = { checked: 0, mapped: 0, named: 0, failed: 0, remaining: 0, skippedNoSocket: false };
  if (!userId || !accountId) return summary;
  if (!sock || !sock.ws || !sock.ws.isOpen) {
    summary.skippedNoSocket = true;
    return summary;
  }

  try {
    const now = Date.now();
    const allUnmapped = await Contact.findAll({
      where: {
        accountId,
        type: 'contact',
        phone: { [Op.is]: null },
        jid: { [Op.like]: '%@lid' },
      },
      order: [['lastSeenAt', 'DESC NULLS LAST']],
      limit: 500,
    });

    const eligible = allUnmapped.filter((c) => {
      const failedAt = failedLidCooldown.get(`${accountId}:${c.jid}`);
      return !failedAt || (now - failedAt) >= FAILED_LID_TTL_MS;
    });
    const targets = eligible.slice(0, Math.max(0, limit));
    summary.checked = targets.length;

    if (targets.length === 0) {
      summary.remaining = await Contact.count({
        where: { accountId, type: 'contact', phone: { [Op.is]: null }, jid: { [Op.like]: '%@lid' } },
      });
      return summary;
    }

    const targetDigits = new Set(targets.map((t) => digitsOf(t.jid)));
    const lidToPhone = await buildLidToPhoneMap(sock, accountId, targetDigits, delayMs);

    for (const target of targets) {
      const phone = lidToPhone.get(digitsOf(target.jid));
      if (!phone) {
        summary.failed += 1;
        failedLidCooldown.set(`${accountId}:${target.jid}`, Date.now());
        continue;
      }
      try {
        await upsertContact({ userId, accountId, jid: target.jid, phone, source: 'usync' });
        failedLidCooldown.delete(`${accountId}:${target.jid}`);
        summary.mapped += 1;
        const bookName = await applyPhoneBookName(accountId, target.jid, phone);
        if (bookName) summary.named += 1;
      } catch (err) {
        summary.failed += 1;
        logger.warn(`[lid-refresh] gagal memetakan ${target.jid} (akun ${accountId}): ${err.message}`);
      }
    }

    summary.remaining = await Contact.count({
      where: { accountId, type: 'contact', phone: { [Op.is]: null }, jid: { [Op.like]: '%@lid' } },
    });
  } catch (err) {
    logger.warn(`[lid-refresh] error saat memproses akun ${accountId}: ${err.message}`);
  }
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
  lastAutoRunAt.set(key, now);
  const timer = setTimeout(async () => {
    if (runningAccounts.has(key)) return;
    runningAccounts.add(key);
    try {
      const synced = await ensureInitialContactSync({ userId, accountId, sock });
      if (synced) await sleep(1500);
      const s = await refreshUnmappedLids({ userId, accountId, sock });
      logger.info(`[lid-refresh] akun ${accountId}: dicek=${s.checked} terpetakan=${s.mapped} bernama=${s.named} gagal=${s.failed} sisa=${s.remaining}`);
    } catch (err) {
      logger.warn(`[lid-refresh] akun ${accountId} gagal: ${err.message}`);
    } finally {
      runningAccounts.delete(key);
    }
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
};

module.exports = { refreshUnmappedLids, scheduleLidRefreshAfterConnect, ensureInitialContactSync, DEFAULT_LIMIT };
