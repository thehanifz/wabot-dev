'use strict';
const { Contact } = require('../models');
const { Op } = require('sequelize');
const logger = require('../config/logger');
const { parseJid, phoneFromJid, jidType } = require('../services/contact.service');

const PAGE_SIZE = 20;
const SOURCE_OPTIONS = ['pushName', 'contacts-event', 'usync', 'group-metadata', 'manual'];

const buildPagination = (page, totalPages) => {
  const paginationPages = [];
  const visiblePages = [...new Set([1, page - 1, page, page + 1, totalPages])]
    .filter((number) => number >= 1 && number <= totalPages)
    .sort((a, b) => a - b);
  visiblePages.forEach((number, index) => {
    if (index > 0 && number - visiblePages[index - 1] > 1) paginationPages.push('ellipsis');
    paginationPages.push(number);
  });
  return paginationPages;
};

// ─── GET /users/contacts ─────────────────────────────────────────────────────
exports.getContacts = async (req, res, next) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const q = (req.query.q || '').trim();
    const typeFilter = ['contact', 'group'].includes(req.query.type) ? req.query.type : '';
    const sourceFilter = SOURCE_OPTIONS.includes(req.query.source) ? req.query.source : '';

    const where = { userId: req.user.id };
    if (typeFilter) where.type = typeFilter;
    if (sourceFilter) where.source = sourceFilter;
    if (q) {
      where[Op.or] = [
        { jid: { [Op.iLike]: `%${q}%` } },
        { name: { [Op.iLike]: `%${q}%` } },
        { phone: { [Op.iLike]: `%${q}%` } },
      ];
    }

    const count = await Contact.count({ where });
    const totalPages = Math.ceil(count / PAGE_SIZE);
    const page = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const contacts = await Contact.findAll({
      where,
      order: [['lastSeenAt', 'DESC NULLS LAST'], ['createdAt', 'DESC']],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });

    res.render('user-contacts', {
      title: 'Kontak',
      user: req.user,
      contacts,
      currentPage: page,
      totalPages,
      totalCount: count,
      pageSize: PAGE_SIZE,
      paginationPages: buildPagination(page, totalPages),
      filterQ: q,
      filterType: typeFilter,
      filterSource: sourceFilter,
      csrfToken: req.csrfToken(),
      messages: req.flash(),
    });
  } catch (err) {
    logger.error('[contactPages.getContacts]', err);
    next(err);
  }
};

// ─── POST /users/contacts (tambah manual / perbarui bila JID sudah ada) ──────
exports.createContact = async (req, res, next) => {
  try {
    const jid = (req.body.jid || '').trim();
    const name = (req.body.name || '').trim();

    if (!jid || !name) {
      req.flash('error_msg', 'JID dan nama wajib diisi.');
      return res.redirect('/users/contacts');
    }
    const { user, server } = parseJid(jid);
    if (!user || !server || !['s.whatsapp.net', 'lid', 'g.us'].includes(server)) {
      req.flash('error_msg', 'Format JID tidak valid. Contoh: 62812xxxx@s.whatsapp.net, 12345@lid, 12036xxxx@g.us');
      return res.redirect('/users/contacts');
    }

    const [contact, created] = await Contact.findOrCreate({
      where: { userId: req.user.id, jid },
      defaults: {
        userId: req.user.id,
        jid,
        type: jidType(jid),
        phone: phoneFromJid(jid),
        name,
        source: 'manual',
        lastSeenAt: new Date(),
      },
    });

    if (!created) {
      await contact.update({ name, source: 'manual' });
      req.flash('success_msg', `Kontak "${name}" diperbarui (sekarang manual, tidak akan ditimpa otomatis).`);
    } else {
      req.flash('success_msg', `Kontak "${name}" ditambahkan.`);
    }
    return res.redirect('/users/contacts');
  } catch (err) {
    logger.error('[contactPages.createContact]', err);
    next(err);
  }
};

// ─── POST /users/contacts/:id (ubah nama -> jadi manual) ─────────────────────
exports.updateContact = async (req, res, next) => {
  try {
    const id = /^\d+$/.test(String(req.params.id)) ? parseInt(req.params.id, 10) : null;
    const name = (req.body.name || '').trim();
    if (!id || !name) {
      req.flash('error_msg', 'Nama wajib diisi.');
      return res.redirect('/users/contacts');
    }
    const contact = await Contact.findOne({ where: { id, userId: req.user.id } });
    if (!contact) {
      req.flash('error_msg', 'Kontak tidak ditemukan.');
      return res.redirect('/users/contacts');
    }
    await contact.update({ name, source: 'manual' });
    req.flash('success_msg', `Nama kontak diubah menjadi "${name}" (manual).`);
    return res.redirect('/users/contacts');
  } catch (err) {
    logger.error('[contactPages.updateContact]', err);
    next(err);
  }
};

// ─── POST /users/contacts/:id/delete ─────────────────────────────────────────
// Menghapus baris kontak — tampilannya kembali ke nama/nomor otomatis (fallback).
// Pesan yang sudah masuk tidak ikut terhapus.
exports.deleteContact = async (req, res, next) => {
  try {
    const id = /^\d+$/.test(String(req.params.id)) ? parseInt(req.params.id, 10) : null;
    if (!id) {
      req.flash('error_msg', 'Kontak tidak ditemukan.');
      return res.redirect('/users/contacts');
    }
    const contact = await Contact.findOne({ where: { id, userId: req.user.id } });
    if (!contact) {
      req.flash('error_msg', 'Kontak tidak ditemukan.');
      return res.redirect('/users/contacts');
    }
    await contact.destroy();
    req.flash('success_msg', 'Kontak dihapus — tampilannya kembali ke nama/nomor otomatis.');
    return res.redirect('/users/contacts');
  } catch (err) {
    logger.error('[contactPages.deleteContact]', err);
    next(err);
  }
};

// ─── POST /users/contacts/refresh-names (petakan LID tanpa nomor HP) ─────────
// Menjalankan job pemetaan LID -> nomor HP (USync, maks. 20 LID per klik)
// untuk semua device user yang sedang terhubung, lalu menerapkan nama buku
// alamat dari baris PN bila ada. Mengembalikan ringkasan lewat flash message.
exports.refreshContactNames = async (req, res, next) => {
  try {
    const { WhatsAppAccount } = require('../models');
    const BaileysService = require('../services/baileys.service');
    const { refreshUnmappedLids } = require('../services/lid-refresh.service');

    const accounts = await WhatsAppAccount.findAll({ where: { userId: req.user.id, status: 'connected' } });
    const total = { checked: 0, mapped: 0, named: 0, failed: 0 };
    let ran = false;
    let budget = 20; // maks. 20 LID per klik (semua akun digabung)
    for (const account of accounts) {
      if (budget <= 0) break;
      const sock = BaileysService.getSocket(account.id);
      if (!sock) continue;
      ran = true;
      const s = await refreshUnmappedLids({ userId: req.user.id, accountId: account.id, sock, limit: budget, delayMs: 400 });
      total.checked += s.checked;
      total.mapped += s.mapped;
      total.named += s.named;
      total.failed += s.failed;
      budget -= s.checked;
    }
    const remaining = await Contact.count({
      where: { userId: req.user.id, type: 'contact', phone: { [Op.is]: null }, jid: { [Op.like]: '%@lid' } },
    });

    if (!ran) {
      req.flash('error_msg', 'Tidak ada device yang terhubung — hubungkan device dulu untuk memperbarui nama.');
    } else if (total.checked === 0) {
      req.flash('success_msg', `Semua LID sudah terpetakan. Masih tanpa nomor HP: ${remaining}.`);
    } else {
      req.flash('success_msg', `Perbarui nama selesai: ${total.mapped} LID terpetakan ke nomor HP (${total.named} memakai nama buku alamat), ${total.failed} gagal, ${remaining} LID masih tanpa nomor HP.`);
    }
    return res.redirect('/users/contacts');
  } catch (err) {
    logger.error('[contactPages.refreshContactNames]', err);
    next(err);
  }
};
