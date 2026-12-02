// services/baileys-handlers/contact.handler.js — mendengarkan event kontak Baileys.
//
// WhatsApp mendorong info kontak (nama dari buku alamat HP pemilik nomor /
// notify name) lewat event 'contacts.upsert' & 'contacts.update'.
// Handler ini menyimpannya ke tabel Contacts (sumber 'contacts-event').
// Tidak pernah throw — kegagalan dicatat di log saja.
'use strict';

const { WhatsAppAccount } = require('../../models');
const { upsertContact } = require('../contact.service');
const logger = require('../../config/logger');

const handleContactsUpsert = async (contacts, accountId) => {
  try {
    if (!Array.isArray(contacts) || contacts.length === 0) return;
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
      if (!name) continue; // tanpa nama, baris kontak tidak menambah info apa pun
      await upsertContact({
        userId: account.userId,
        jid,
        name,
        source: addressBookName ? 'contacts-event' : 'pushName',
      });
    }
  } catch (err) {
    logger.error(`[kontak] handleContactsUpsert gagal (akun ${accountId}): ${err.message}`);
  }
};

module.exports = { handleContactsUpsert };
