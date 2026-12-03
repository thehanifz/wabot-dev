// services/baileys-handlers/phone-share.handler.js — event 'chats.phoneNumberShare'.
//
// WhatsApp mengirim event ini saat si pengirim LID membagikan nomor HP-nya
// (protocol message SHARE_PHONE_NUMBER): { lid, jid } dengan lid format @lid
// dan jid format @s.whatsapp.net. Ini satu-satunya jalur live LID -> nomor HP
// yang disediakan WhatsApp/Baileys (Baileys sendiri hanya me-emit event ini,
// tidak memakainya — lihat lib/Socket/messages-recv.js).
//
// Handler menulis nomor ke baris LID lalu menerapkan nama buku alamat dari
// baris PN — supaya pesan dari LID itu tampil dengan nama simpanan HP, bukan
// nama profil pengirim. Tidak pernah throw — kegagalan dicatat di log saja.
'use strict';

const { WhatsAppAccount } = require('../../models');
const { upsertContact, applyPhoneBookName, phoneFromJid } = require('../contact.service');
const logger = require('../../config/logger');

const handlePhoneNumberShare = async (share, accountId) => {
  try {
    const lid = share && share.lid;
    const jid = share && share.jid;
    if (!lid || !jid || typeof lid !== 'string' || typeof jid !== 'string') return;
    if (!lid.endsWith('@lid') || !jid.endsWith('@s.whatsapp.net')) return;
    const account = await WhatsAppAccount.findByPk(accountId);
    if (!account) return;
    const phone = phoneFromJid(jid);
    if (!phone) return;
    await upsertContact({ userId: account.userId, accountId: account.id, jid: lid, phone, source: 'usync' });
    const name = await applyPhoneBookName(account.id, lid, phone);
    logger.info(`[kontak] phoneNumberShare: ${lid} -> ${phone}${name ? ` (${name})` : ''} (akun ${accountId})`);
  } catch (err) {
    logger.error(`[kontak] handlePhoneNumberShare gagal (akun ${accountId}): ${err.message}`);
  }
};

module.exports = { handlePhoneNumberShare };
