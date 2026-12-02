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

const { Contact } = require('../models');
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
  if (server === 's.whatsapp.net' && user && /^\d+$/.test(user)) return user;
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

const upsertContact = async ({ userId, jid, type, phone, name, source }) => {
  if (!userId || !jid) return null;
  try {
    const values = {
      userId,
      jid,
      type: type || jidType(jid),
      phone: phone || phoneFromJid(jid) || null,
      name: name || null,
      source: source || 'pushName',
      lastSeenAt: new Date(),
    };

    const [contact, created] = await Contact.findOrCreate({
      where: { userId, jid },
      defaults: values,
    });
    if (created) return contact;

    // Entri manual: jangan sentuh name/phone/type/source.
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
    logger.error(`[kontak] Gagal upsert ${jid}: ${err.message}`);
    return null;
  }
};

// Terapkan nama buku alamat dari baris PN ke baris LID.
// Dipakai resolver & job latar: bila LID sudah terpetakan ke nomor HP, nama yang
// tampil harus nama buku alamat (baris @s.whatsapp.net), bukan notify si LID.
// Mengembalikan nama buku alamat yang diterapkan, atau null bila tidak ada.
// TIDAK PERNAH menyentuh entri manual (baik baris LID maupun tampilannya).
const applyPhoneBookName = async (userId, lidJid, phone) => {
  if (!userId || !lidJid || !phone) return null;
  try {
    const pnJid = `${phone}@s.whatsapp.net`;
    const pn = await Contact.findOne({ where: { userId, jid: pnJid } });
    if (!pn || !pn.name) return null;
    const lid = await Contact.findOne({ where: { userId, jid: lidJid } });
    if (!lid || lid.source === 'manual') return null;
    if (lid.name !== pn.name || lid.source !== 'contacts-event') {
      await lid.update({ name: pn.name, source: 'contacts-event', lastSeenAt: new Date() });
    }
    return pn.name;
  } catch (err) {
    logger.error(`[kontak] Gagal terapkan nama buku alamat untuk ${lidJid}: ${err.message}`);
    return null;
  }
};

module.exports = { parseJid, jidType, phoneFromJid, formatPhone, upsertContact, applyPhoneBookName, NAME_SOURCE_RANK };
