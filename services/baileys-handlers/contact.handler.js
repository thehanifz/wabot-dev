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
      // Nama dari buku alamat HP lebih utama; fallback ke notify name.
      const name = c.name || c.notify || c.verifiedName || null;
      if (!name) continue; // tanpa nama, baris kontak tidak menambah info apa pun
      await upsertContact({
        userId: account.userId,
        jid,
        name,
        source: 'contacts-event',
      });
    }
  } catch (err) {
    logger.error(`[kontak] handleContactsUpsert gagal (akun ${accountId}): ${err.message}`);
  }
};

module.exports = { handleContactsUpsert };
