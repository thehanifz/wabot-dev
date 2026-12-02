// services/baileys-handlers/contact.handler.js — mendengarkan event kontak Baileys.
//
// WhatsApp mendorong info kontak (nama dari buku alamat HP pemilik nomor /
// notify name) lewat event 'contacts.upsert' & 'contacts.update'.
// Handler ini menyimpannya ke tabel Contacts (sumber 'contacts-event').
// Selain nama, entri kontak Baileys membawa pemetaan LID <-> nomor HP:
// Contact.id bisa berupa JID @lid atau @s.whatsapp.net, dan field opsional
// `lid` (format @lid) + `jid` (format @s.whatsapp.net) melengkapi pasangannya.
// Bila keduanya diketahui, nomor ditulis ke baris LID lalu nama buku alamat
// diterapkan — supaya pesan dari LID itu tampil dengan nama simpanan HP,
// bukan nama profil pengirim. Tidak pernah throw — kegagalan dicatat di log saja.
'use strict';

const { WhatsAppAccount } = require('../../models');
const { upsertContact, applyPhoneBookName, phoneFromJid } = require('../contact.service');
const logger = require('../../config/logger');

// Normalisasi nilai mentah menjadi JID @lid / @s.whatsapp.net (atau null).
const asLidJid = (v) => {
  if (!v || typeof v !== 'string') return null;
  if (v.endsWith('@lid')) return v;
  if (/^\d+$/.test(v)) return `${v}@lid`;
  return null;
};
const asPhoneJid = (v) => {
  if (!v || typeof v !== 'string') return null;
  if (v.endsWith('@s.whatsapp.net')) return v;
  if (/^\d+$/.test(v)) return `${v}@s.whatsapp.net`;
  return null;
};

const handleContactsUpsert = async (contacts, accountId) => {
  try {
    if (!Array.isArray(contacts) || contacts.length === 0) return;
    // Log diagnostik: membedakan "WhatsApp tidak mengirim" vs "dikirim tapi tak bernama".
    const named = contacts.filter((c) => c && c.name && String(c.name).trim()).length;
    const withLid = contacts.filter((c) => c && (c.lid || c.jid)).length;
    logger.info(`[kontak] upsert akun ${accountId}: ${contacts.length} entri (dgn nama: ${named}, dgn lid/jid: ${withLid})`);
    const account = await WhatsAppAccount.findByPk(accountId);
    if (!account) return;

    for (const c of contacts) {
      const jid = c && c.id;
      if (!jid || typeof jid !== 'string') continue;
      // Nama dari buku alamat HP (c.name) lebih utama; fallback ke notify name.
      // Sumber dicatat sesuai asal nama agar peringkat upsert bekerja:
      // 'contacts-event' HANYA bila nama memang dari buku alamat; bila jatuh
      // ke notify/verifiedName, sumbernya 'pushName' (peringkat lebih rendah).
      const addressBookName = c.name && String(c.name).trim() ? String(c.name).trim() : null;
      const fallbackName = c.notify && String(c.notify).trim()
        ? String(c.notify).trim()
        : (c.verifiedName && String(c.verifiedName).trim() ? String(c.verifiedName).trim() : null);
      const name = addressBookName || fallbackName || null;
      if (name) {
        await upsertContact({
          userId: account.userId,
          jid,
          name,
          source: addressBookName ? 'contacts-event' : 'pushName',
        });
      }
      // Pemetaan LID <-> nomor HP dari field id/lid/jid entri ini.
      // Dijalankan juga bila entri tanpa nama (pemetaan tetap berharga).
      const phoneJid = asPhoneJid(c.jid) || asPhoneJid(jid);
      const lidJid = asLidJid(c.lid) || asLidJid(jid);
      if (phoneJid && lidJid && phoneJid !== lidJid) {
        const phone = phoneFromJid(phoneJid);
        if (phone) {
          await upsertContact({ userId: account.userId, jid: lidJid, phone, source: 'usync' });
          await applyPhoneBookName(account.userId, lidJid, phone);
        }
      }
    }
  } catch (err) {
    logger.error(`[kontak] handleContactsUpsert gagal (akun ${accountId}): ${err.message}`);
  }
};

module.exports = { handleContactsUpsert };
