// services/contact.service.js — utilitas JID + upsert tabel Contacts.
//
// Aturan prioritas (berlaku untuk semua sumber otomatis):
// - Entri source='manual' TIDAK PERNAH ditimpa oleh sumber otomatis
//   (hanya lastSeenAt yang diperbarui).
// - Sumber otomatis hanya mengisi field yang masih kosong + memperbarui lastSeenAt.
'use strict';

const { Contact } = require('../models');
const logger = require('../config/logger');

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

    // Sumber otomatis: hanya isi field yang masih kosong.
    const patch = { lastSeenAt: new Date() };
    if (!contact.name && values.name) {
      patch.name = values.name;
      patch.source = values.source;
    }
    if (!contact.phone && values.phone) patch.phone = values.phone;
    await contact.update(patch);
    return contact;
  } catch (err) {
    logger.error(`[kontak] Gagal upsert ${jid}: ${err.message}`);
    return null;
  }
};

module.exports = { parseJid, jidType, phoneFromJid, formatPhone, upsertContact };
