// services/baileys-handlers/history.handler.js — sinkron kontak PER SESI.
//
// Jawaban atas "apakah ada burst terjadwal": TIDAK — burst BUKAN timer.
// Burst adalah history sync yang dikirim WhatsApp saat socket (re)connect:
// event 'messaging-history.set' membawa daftar kontak + chat (beserta nama
// dari buku alamat HP). Tanpa listener ini, sync bulk terlewat dan kontak
// hanya terisi dari pesan masuk (pushName) — itulah kenapa akun 6 hanya
// punya 42 kontak sementara wa3.7 punya 1675 (burst-nya tertangkap 1 Des
// 21:xx lewat contacts.upsert).
//
// Handler ini berjalan untuk SETIAP sesi, setiap (re)connect, tanpa
// menunggu dorongan acak WhatsApp:
//   1. contacts[] bulk -> diteruskan ke handleContactsUpsert (nama buku
//      alamat + pemetaan LID<->nomor, sama seperti contacts.upsert).
//   2. chats[] 1:1 -> nama chat disimpan sebagai nama kontak (sumber
//      'pushName', peringkat 10: mengisi yang kosong, TIDAK PERNAH menimpa
//      nama buku alamat) + nomor HP terisi otomatis dari JID-nya, supaya
//      lid-refresh punya bahan reverse lookup. Grup dilewati (subjek grup
//      sudah ditangani groupMetadata).
// Idempotent (upsert) — sync boleh datang berulang (progress/isLatest).
// Tidak pernah throw — kegagalan dicatat di log saja.
'use strict';

const { WhatsAppAccount } = require('../../models');
const { bulkUpsertContacts } = require('../contact.service');
const { handleContactsUpsert } = require('./contact.handler');
const logger = require('../../config/logger');

const isIndividualJid = (jid) =>
  typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));

const cleanName = (v) => (v && typeof v === 'string' && v.trim() ? v.trim() : null);

const handleHistorySync = async (history, accountId) => {
  try {
    const account = await WhatsAppAccount.findByPk(accountId);
    if (!account) return;
    const { chats, contacts, isLatest, progress, syncType } = history || {};
    const contactCount = Array.isArray(contacts) ? contacts.length : 0;
    const chatCount = Array.isArray(chats) ? chats.length : 0;
    logger.info(`[kontak] history-sync akun ${accountId}: ${contactCount} kontak, ${chatCount} chat (isLatest=${!!isLatest}, progress=${progress ?? '-'}, syncType=${syncType ?? '-'})`);

    // 1. Daftar kontak bulk (nama buku alamat + pemetaan LID<->nomor).
    if (contactCount > 0) {
      await handleContactsUpsert(contacts, accountId);
    }

    // 2. Nama chat 1:1 (percakapan) — mengisi nama + nomor HP kontak (termasuk JID @s.whatsapp.net tanpa nama untuk bahan reverse lookup).
    if (chatCount > 0) {
      const chatItems = [];
      for (const chat of chats) {
        const jid = chat && chat.id;
        if (!isIndividualJid(jid)) continue;
        const name = cleanName(chat && chat.name);
        if (!name && !jid.endsWith('@s.whatsapp.net')) continue;
        chatItems.push({ jid, name, source: 'pushName' });
      }
      if (chatItems.length > 0) {
        await bulkUpsertContacts(account.userId, account.id, chatItems);
      }
    }
  } catch (err) {
    logger.error(`[kontak] handleHistorySync gagal (akun ${accountId}): ${err.message}`);
  }
};

module.exports = { handleHistorySync };
