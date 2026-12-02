// services/contact-resolver.js — mengubah JID mentah menjadi label tampilan.
//
// Urutan resolusi (untuk satu JID):
//   0. Nama manual selalu menang (semua jenis JID)
//   1. Grup: Contacts.name, lalu nama grup via sock.groupMetadata (untuk @g.us)
//   2. LID: nama buku alamat dari baris PN (via nomor HP, dari baris Contacts
//      maupun hasil USync) — menang atas notify/pushName si LID; lalu nama
//      Contacts si LID, snapshot pushName, nomor HP terformat, JID mentah
//   3. Kontak biasa (@s.whatsapp.net): Contacts.name, snapshot pushName,
//      nomor HP diformat rapi, JID mentah (tidak pernah throw)
//
// Live lookup (groupMetadata / USync) dibatasi budget per pemanggilan resolveMany
// (default 3) supaya render halaman tidak melambat; hasilnya di-cache di tabel
// Contacts sehingga render berikutnya tidak perlu query live lagi.
'use strict';

const { Op } = require('sequelize');
const { Contact } = require('../models');
const { parseJid, formatPhone, phoneFromJid, upsertContact, applyPhoneBookName } = require('./contact.service');
const logger = require('../config/logger');

const DEFAULT_LIVE_BUDGET = 3;
const LID_RETRY_MS = 60 * 60 * 1000; // coba USync ulang untuk LID yang sama maks. 1x/jam
const lidAttemptedAt = new Map(); // lid -> timestamp ms (cache negatif di memori)

const isGroupJid = (jid) => parseJid(jid).server === 'g.us';
const isLidJid = (jid) => parseJid(jid).server === 'lid';

// Nama grup dari socket + cache ke Contacts. Best-effort, tidak pernah throw.
const fetchGroupName = async (sock, groupJid, userId) => {
  if (!sock || typeof sock.groupMetadata !== 'function') return null;
  try {
    const meta = await sock.groupMetadata(groupJid);
    const subject = meta && meta.subject ? String(meta.subject).trim() : null;
    if (subject && userId) {
      await upsertContact({ userId, jid: groupJid, type: 'group', name: subject, source: 'group-metadata' });
    }
    return subject;
  } catch (err) {
    logger.warn(`[resolver] groupMetadata gagal untuk ${groupJid}: ${err.message}`);
    return null;
  }
};

// LID -> nomor HP lewat USync (Baileys 6.7.24: USyncQuery + LID protocol).
// Best-effort: timeout 8 detik, gagal = null (fallback rapi, bukan error).
const fetchPhoneForLid = async (sock, lidJid) => {
  if (!sock || typeof sock.executeUSyncQuery !== 'function') return null;
  try {
    const { USyncQuery, USyncUser } = require('@whiskeysockets/baileys');
    const query = new USyncQuery().withContactProtocol().withLIDProtocol();
    query.withUser(new USyncUser().withId(lidJid));
    const result = await Promise.race([
      sock.executeUSyncQuery(query),
      new Promise((_, reject) => setTimeout(() => reject(new Error('USync timeout')), 8000)),
    ]);
    if (!result || !Array.isArray(result.list)) return null;
    for (const entry of result.list) {
      // Server bisa mengembalikan nomor HP di entry.id (sebagai JID PN)
      // atau di field lid (sebagai digit mentah). Terima keduanya.
      const candidates = [entry.id, entry.lid];
      for (const cand of candidates) {
        const phone = phoneFromJid(cand);
        if (phone) return phone;
        if (cand && /^\d{8,16}$/.test(String(cand))) return String(cand);
      }
    }
    return null;
  } catch (err) {
    logger.warn(`[resolver] USync LID gagal untuk ${lidJid}: ${err.message}`);
    return null;
  }
};

const tryResolveLidPhone = async (sock, lidJid, userId) => {
  const now = Date.now();
  const last = lidAttemptedAt.get(lidJid);
  if (last && now - last < LID_RETRY_MS) return null;
  lidAttemptedAt.set(lidJid, now);
  const phone = await fetchPhoneForLid(sock, lidJid);
  if (phone && userId) {
    await upsertContact({ userId, jid: lidJid, phone, source: 'usync' });
  }
  return phone;
};

// Resolve SATU jid. opts: { sock, senderName, contactMap?, budget? }
const resolveDisplay = async (jid, userId, opts = {}) => {
  const raw = jid || null;
  if (!raw) return { label: '—', title: '', raw, phone: null, isGroup: false, resolvedVia: 'fallback' };

  const { sock = null, senderName = null, contactMap = null, budget = null } = opts;
  const group = isGroupJid(raw);

  const contact = contactMap
    ? (contactMap.get(raw) || null)
    : (userId ? await Contact.findOne({ where: { userId, jid: raw } }) : null);

  // 0. Nama manual selalu menang (semua jenis JID).
  if (contact && contact.source === 'manual' && contact.name) {
    const phone = contact.phone || phoneFromJid(raw);
    return {
      label: contact.name,
      title: phone ? `${formatPhone(phone)} · ${raw}` : raw,
      raw, phone, isGroup: group, resolvedVia: 'manual',
    };
  }

  // 1. Grup: nama dari Contacts, atau groupMetadata (pakai budget live).
  if (group) {
    if (contact && contact.name) {
      return {
        label: contact.name,
        title: raw,
        raw, phone: null, isGroup: true, resolvedVia: contact.source,
      };
    }
    if (sock && (!budget || budget.remaining > 0)) {
      if (budget) budget.remaining -= 1;
      const groupName = await fetchGroupName(sock, raw, userId);
      if (groupName) {
        return { label: groupName, title: raw, raw, phone: null, isGroup: true, resolvedVia: 'group-metadata' };
      }
    }
    return { label: raw, title: raw, raw, phone: null, isGroup: true, resolvedVia: 'fallback' };
  }

  // 2. LID: nama buku alamat (via nomor HP) menang atas notify/pushName.
  if (isLidJid(raw)) {
    let phone = contact && contact.phone ? contact.phone : null;
    if (!phone && sock && (!budget || budget.remaining > 0)) {
      if (budget) budget.remaining -= 1;
      phone = await tryResolveLidPhone(sock, raw, userId);
    }
    if (phone && userId) {
      const bookName = await applyPhoneBookName(userId, raw, phone);
      if (bookName) {
        return {
          label: bookName,
          title: `${formatPhone(phone)} · ${raw}`,
          raw, phone, isGroup: false, resolvedVia: 'contacts-event',
        };
      }
    }
    if (contact && contact.name) {
      return {
        label: contact.name,
        title: phone ? `${formatPhone(phone)} · ${raw}` : raw,
        raw, phone, isGroup: false, resolvedVia: contact.source,
      };
    }
    if (senderName) {
      return { label: senderName, title: raw, raw, phone, isGroup: false, resolvedVia: 'pushName-snapshot' };
    }
    if (phone) {
      return { label: formatPhone(phone), title: raw, raw, phone, isGroup: false, resolvedVia: 'usync' };
    }
    return { label: raw, title: 'LID belum terpetakan ke nomor HP', raw, phone: null, isGroup: false, resolvedVia: 'fallback' };
  }

  // 3. Kontak biasa (@s.whatsapp.net): nama Contacts, pushName, nomor rapi.
  if (contact && contact.name) {
    const phone = contact.phone || phoneFromJid(raw);
    return {
      label: contact.name,
      title: phone ? `${formatPhone(phone)} · ${raw}` : raw,
      raw, phone, isGroup: false, resolvedVia: contact.source,
    };
  }
  if (senderName) {
    return { label: senderName, title: raw, raw, phone: phoneFromJid(raw), isGroup: false, resolvedVia: 'pushName-snapshot' };
  }
  const phone = phoneFromJid(raw);
  if (phone) {
    return { label: formatPhone(phone), title: raw, raw, phone, isGroup: false, resolvedVia: 'format' };
  }
  return { label: raw, title: raw, raw, phone: null, isGroup, resolvedVia: 'fallback' };
};

// Resolve BANYAK jid sekaligus (satu query Contacts untuk semua).
// entries: [{ jid, accountId, senderName }]
// getSock: (accountId) => sock | null — dipakai untuk live lookup (grup/USync).
// Mengembalikan Map: jid -> hasil resolveDisplay.
const resolveMany = async (entries, userId, getSock) => {
  const unique = new Map(); // jid -> entry pertama (senderName ikut entry itu)
  for (const e of entries || []) {
    if (e && e.jid && !unique.has(e.jid)) unique.set(e.jid, e);
  }
  const jids = [...unique.keys()];

  const contacts = (userId && jids.length > 0)
    ? await Contact.findAll({ where: { userId, jid: { [Op.in]: jids } } })
    : [];
  const contactMap = new Map(contacts.map((c) => [c.jid, c]));

  const budget = { remaining: DEFAULT_LIVE_BUDGET };
  const out = new Map();
  for (const jid of jids) {
    const entry = unique.get(jid);
    const sock = typeof getSock === 'function' ? (getSock(entry.accountId) || null) : null;
    out.set(jid, await resolveDisplay(jid, userId, {
      sock,
      senderName: entry.senderName || null,
      contactMap,
      budget,
    }));
  }
  return out;
};

// Susun label satu baris pesan masuk dari hasil resolveMany:
// "Nama Grup — Nama Pengirim" untuk grup, atau nama/nomor pengirim.
const composeMessageLabel = (msg, labels) => {
  const from = msg.from || msg.senderId || null;
  const groupId = msg.groupId || null;
  const senderKey = msg.senderId || from;

  if (groupId) {
    const group = labels.get(groupId);
    const sender = senderKey && senderKey !== groupId ? labels.get(senderKey) : null;
    const groupLabel = group ? group.label : groupId;
    const senderLabel = sender ? sender.label : (senderKey && senderKey !== groupId ? (msg.senderName || null) : null);
    return {
      label: senderLabel ? `${groupLabel} — ${senderLabel}` : groupLabel,
      title: `Grup: ${groupId}${senderKey ? ` · Pengirim: ${senderKey}` : ''}`,
    };
  }

  const resolved = senderKey ? labels.get(senderKey) : null;
  if (resolved) return { label: resolved.label, title: resolved.title };
  return { label: msg.senderName || from || '—', title: from || '' };
};

module.exports = { resolveDisplay, resolveMany, composeMessageLabel, isGroupJid, isLidJid, tryResolveLidPhone };
