// services/contact.service.js — utilitas JID + upsert tabel Contacts.
//
// Aturan prioritas (berlaku untuk semua sumber otomatis):
// - Entri source='manual' TIDAK PERNAH ditimpa oleh sumber otomatis
//   (hanya lastSeenAt yang diperbarui).
// - Nama buku alamat HP (source 'contacts-event') berperingkat PALING TINGGI
//   di antara sumber otomatis: nama simpanan pengguna menang atas notify /
//   pushName si pengirim. Nama otomatis boleh ditimpa bila sumber yang masuk
//   berperingkat lebih tinggi; peringkat sama atau lebih rendah hanya mengisi
//   bila field masih kosong.
// - 'usync' tidak pernah membawa nama (hanya mengisi phone hasil pemetaan LID).
'use strict';

const { Op } = require('sequelize');
const { Contact, sequelize } = require('../models');
const logger = require('../config/logger');

// Peringkat sumber otomatis untuk field `name` (lebih tinggi = lebih dipercaya).
const NAME_SOURCE_RANK = {
  'contacts-event': 30, // nama dari buku alamat HP
  'group-metadata': 20, // subjek grup dari WhatsApp
  pushName: 10, // notify / pushName si pengirim
  usync: 0, // tidak pernah membawa nama
  manual: 100, // tidak pernah disentuh di sini
};

const parseJid = (jid) => {
  if (!jid || typeof jid !== 'string') return { user: null, server: null };
  const [user, server] = jid.split('@');
  return { user: user || null, server: server || null };
};

const jidType = (jid) => {
  const { server } = parseJid(jid);
  if (server === 'g.us') return 'group';
  return 'contact';
};

// Nomor HP dari JID @s.whatsapp.net; null untuk @lid / @g.us.
const phoneFromJid = (jid) => {
  const { user, server } = parseJid(jid);
  if (server === 's.whatsapp.net' && user) {
    const baseUser = user.split(':')[0];
    if (/^\d+$/.test(baseUser)) return baseUser;
  }
  return null;
};

// '6283164996569@s.whatsapp.net' -> '+62 831-6499-6569'
// '62812...' (tanpa domain) juga diterima.
const formatPhone = (jidOrDigits) => {
  const digits = String(jidOrDigits || '').split('@')[0].replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('62')) {
    const rest = digits.slice(2);
    if (rest.length <= 3) return `+62 ${rest}`;
    if (rest.length <= 7) return `+62 ${rest.slice(0, 3)}-${rest.slice(3)}`;
    return `+62 ${rest.slice(0, 3)}-${rest.slice(3, 7)}-${rest.slice(7)}`;
  }
  return `+${digits}`;
};

const upsertContact = async ({ userId, accountId, jid, type, phone, name, source }) => {
  if (!userId || !accountId || !jid) return null;
  try {
    const values = {
      userId,
      accountId,
      jid,
      type: type || jidType(jid),
      phone: phone || phoneFromJid(jid) || null,
      name: name || null,
      source: source || 'pushName',
      lastSeenAt: new Date(),
    };

    const [contact, created] = await Contact.findOrCreate({
      where: { accountId, jid },
      defaults: values,
    });
    if (created) return contact;

    if (contact.source === 'manual') {
      await contact.update({ lastSeenAt: new Date() });
      return contact;
    }

    // Sumber otomatis: isi field kosong, atau timpa nama bila sumber masuk
    // berperingkat LEBIH TINGGI (nama buku alamat menang atas pushName).
    const patch = { lastSeenAt: new Date() };
    if (values.name) {
      const incomingRank = NAME_SOURCE_RANK[values.source] ?? 0;
      const currentRank = NAME_SOURCE_RANK[contact.source] ?? 0;
      if (!contact.name || incomingRank > currentRank) {
        patch.name = values.name;
        patch.source = values.source;
      }
    }
    if (!contact.phone && values.phone) patch.phone = values.phone;
    await contact.update(patch);
    return contact;
  } catch (err) {
    logger.error(`[kontak] Gagal upsert ${jid} (akun ${accountId}): ${err.message}`);
    return null;
  }
};

// Terapkan nama buku alamat dari baris PN ke baris LID dalam device yang sama.
const applyPhoneBookName = async (accountId, lidJid, phone) => {
  if (!accountId || !lidJid || !phone) return null;
  try {
    const pnJid = `${phone}@s.whatsapp.net`;
    const pn = await Contact.findOne({ where: { accountId, jid: pnJid } });
    if (!pn || !pn.name) return null;
    const lid = await Contact.findOne({ where: { accountId, jid: lidJid } });
    if (!lid || lid.source === 'manual') return null;
    const pnSource = pn.source || 'contacts-event';
    const pnRank = NAME_SOURCE_RANK[pnSource] ?? 0;
    const lidRank = NAME_SOURCE_RANK[lid.source] ?? 0;
    if (!lid.name || (pnRank >= lidRank && lid.name !== pn.name)) {
      await lid.update({ name: pn.name, source: pnSource, lastSeenAt: new Date() });
    }
    return pn.name;
  } catch (err) {
    logger.error(`[kontak] Gagal terapkan nama buku alamat untuk ${lidJid} (akun ${accountId}): ${err.message}`);
    return null;
  }
};

const bulkUpsertContacts = async (userId, accountId, items = []) => {
  if (!userId || !accountId || !Array.isArray(items) || items.length === 0) return { inserted: 0, updated: 0 };
  try {
    // Gabungkan duplikat per JID dalam satu batch sesuai peringkat sumber.
    const merged = new Map();
    for (const item of items) {
      if (!item || !item.jid || typeof item.jid !== 'string') continue;
      const jid = item.jid;
      const type = item.type || jidType(jid);
      const phone = item.phone || phoneFromJid(jid) || null;
      const name = item.name ? String(item.name).trim() || null : null;
      const source = item.source || 'pushName';
      const prev = merged.get(jid);
      if (!prev) {
        merged.set(jid, { userId, accountId, jid, type, phone, name, source });
      } else {
        if (!prev.phone && phone) prev.phone = phone;
        if (name) {
          const inRank = NAME_SOURCE_RANK[source] ?? 0;
          const prevRank = NAME_SOURCE_RANK[prev.source] ?? 0;
          if (!prev.name || inRank > prevRank) {
            prev.name = name;
            prev.source = source;
          }
        }
      }
    }
    if (merged.size === 0) return { inserted: 0, updated: 0 };

    const existingRows = await Contact.findAll({
      where: { accountId, jid: [...merged.keys()] },
    });
    const existingByJid = new Map(existingRows.map((r) => [r.jid, r]));

    const now = new Date();
    const toCreate = [];
    const toUpdate = [];

    for (const entry of merged.values()) {
      const existing = existingByJid.get(entry.jid);
      if (!existing) {
        toCreate.push({ ...entry, lastSeenAt: now });
        continue;
      }
      if (existing.source === 'manual') continue;

      const patch = {};
      if (entry.name) {
        const incomingRank = NAME_SOURCE_RANK[entry.source] ?? 0;
        const currentRank = NAME_SOURCE_RANK[existing.source] ?? 0;
        if ((!existing.name || incomingRank > currentRank) && (existing.name !== entry.name || existing.source !== entry.source)) {
          patch.name = entry.name;
          patch.source = entry.source;
        }
      }
      if (!existing.phone && entry.phone) patch.phone = entry.phone;
      if (Object.keys(patch).length > 0) {
        patch.lastSeenAt = now;
        toUpdate.push({ row: existing, patch });
      }
    }

    if (toCreate.length > 0) {
      await Contact.bulkCreate(toCreate, { ignoreDuplicates: true });
    }
    const BATCH = 25;
    for (let i = 0; i < toUpdate.length; i += BATCH) {
      await Promise.all(toUpdate.slice(i, i + BATCH).map(({ row, patch }) => row.update(patch)));
    }
    return { inserted: toCreate.length, updated: toUpdate.length };
  } catch (err) {
    logger.error(`[kontak] Gagal bulkUpsertContacts akun=${accountId}: ${err.message}`);
    return { inserted: 0, updated: 0 };
  }
};

const buildDeduplicatedContactWhere = (accountId) => ({
  accountId,
  [Op.and]: [
    sequelize.literal(
      `NOT ("Contact"."jid" LIKE '%@lid' AND "Contact"."phone" IS NOT NULL AND EXISTS (SELECT 1 FROM "Contacts" pn WHERE pn."accountId" = "Contact"."accountId" AND pn."jid" = "Contact"."phone" || '@s.whatsapp.net'))`
    ),
  ],
});

module.exports = { parseJid, jidType, phoneFromJid, formatPhone, upsertContact, bulkUpsertContacts, applyPhoneBookName, buildDeduplicatedContactWhere, NAME_SOURCE_RANK };
