'use strict';
const { Contact, WhatsAppAccount, sequelize } = require('../models');
const { Op } = require('sequelize');
const logger = require('../config/logger');
const { escapeSqlLike } = require('../services/media-response.helper');
const { buildDeduplicatedContactWhere } = require('../services/contact.service');

const PAGE_SIZE = 20;
const SOURCE_OPTIONS = ['pushName', 'contacts-event', 'usync', 'group-metadata'];
const REFRESH_COOLDOWN_MS = 15 * 1000;
const lastRefreshByUser = new Map();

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
    const q = (typeof req.query.q === 'string' ? req.query.q : '').trim();
    const typeFilter = ['contact', 'group'].includes(req.query.type) ? req.query.type : '';
    const sourceFilter = SOURCE_OPTIONS.includes(req.query.source) ? req.query.source : '';

    const userDevices = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id', 'name', 'sessionId', 'status'],
      order: [['createdAt', 'ASC']],
    });

    const rawDevice = typeof req.query.device === 'string' ? req.query.device.trim() : '';
    const parsedDeviceId = /^\d+$/.test(rawDevice) ? parseInt(rawDevice, 10) : null;
    const isValidSelected = parsedDeviceId !== null && userDevices.some((d) => d.id === parsedDeviceId);

    // Jika user punya 1 device -> otomatis pilih; jika > 1 device -> kosong sampai user memilih.
    let selectedDeviceId = null;
    if (userDevices.length === 1) {
      selectedDeviceId = userDevices[0].id;
    } else if (userDevices.length > 1 && isValidSelected) {
      selectedDeviceId = parsedDeviceId;
    }

    const needsDeviceSelection = userDevices.length > 1 && selectedDeviceId === null;

    let count = 0;
    let totalPages = 0;
    let page = 1;
    let contacts = [];

    if (selectedDeviceId !== null) {
      const where = buildDeduplicatedContactWhere(selectedDeviceId);
      if (typeFilter) where.type = typeFilter;
      if (sourceFilter) where.source = sourceFilter;
      if (q) {
        const safeQ = escapeSqlLike(q);
        where[Op.or] = [
          { jid: { [Op.iLike]: `%${safeQ}%` } },
          { name: { [Op.iLike]: `%${safeQ}%` } },
          { phone: { [Op.iLike]: `%${safeQ}%` } },
        ];
      }

      count = await Contact.count({ where });
      totalPages = Math.ceil(count / PAGE_SIZE);
      page = totalPages ? Math.min(requestedPage, totalPages) : 1;
      contacts = await Contact.findAll({
        where,
        order: [
          [sequelize.literal("LOWER(NULLIF(TRIM(\"name\"), '')) ASC NULLS LAST")],
          ['jid', 'ASC'],
        ],
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      });
    }

    res.render('user-contacts', {
      title: 'Kontak',
      user: req.user,
      contacts,
      userDevices,
      selectedDeviceId,
      needsDeviceSelection,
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

// ─── POST /users/contacts/refresh-names (sinkron & petakan LID per device) ──
exports.refreshContactNames = async (req, res, next) => {
  const rawDevice = typeof req.body?.device === 'string' ? req.body.device.trim() : '';
  const selectedDeviceId = /^\d+$/.test(rawDevice) ? parseInt(rawDevice, 10) : null;
  const redirectUrl = selectedDeviceId ? `/users/contacts?device=${selectedDeviceId}` : '/users/contacts';

  try {
    const now = Date.now();
    const prevRun = lastRefreshByUser.get(req.user.id) || 0;
    if (now - prevRun < REFRESH_COOLDOWN_MS) {
      const waitSec = Math.ceil((REFRESH_COOLDOWN_MS - (now - prevRun)) / 1000);
      req.flash('error_msg', `Tunggu ${waitSec} detik sebelum memperbarui nama lagi.`);
      return res.redirect(redirectUrl);
    }
    lastRefreshByUser.set(req.user.id, now);

    const BaileysService = require('../services/baileys.service');
    const { refreshUnmappedLids, ensureInitialContactSync } = require('../services/lid-refresh.service');

    const where = { userId: req.user.id, status: 'connected' };
    if (selectedDeviceId) where.id = selectedDeviceId;

    const accounts = await WhatsAppAccount.findAll({ where });
    const total = { checked: 0, mapped: 0, named: 0, failed: 0 };
    let ran = false;
    let budget = 20;

    for (const account of accounts) {
      if (budget <= 0) break;
      const sock = BaileysService.getSocket(account.id);
      if (!sock) continue;
      ran = true;
      await ensureInitialContactSync({ userId: req.user.id, accountId: account.id, sock, force: true });
      const s = await refreshUnmappedLids({ userId: req.user.id, accountId: account.id, sock, limit: budget, delayMs: 400 });
      total.checked += s.checked;
      total.mapped += s.mapped;
      total.named += s.named;
      total.failed += s.failed;
      budget -= s.checked;
    }

    const accountIds = accounts.map((a) => a.id);
    const remaining = accountIds.length > 0
      ? await Contact.count({
        where: { accountId: { [Op.in]: accountIds }, type: 'contact', phone: { [Op.is]: null }, jid: { [Op.like]: '%@lid' } },
      })
      : 0;

    if (!ran) {
      req.flash('error_msg', 'Tidak ada device yang terhubung — hubungkan device dulu untuk memperbarui nama.');
    } else if (total.checked === 0) {
      req.flash('success_msg', `Semua LID sudah terpetakan. Masih tanpa nomor HP: ${remaining}.`);
    } else {
      req.flash('success_msg', `Perbarui nama selesai: ${total.mapped} LID terpetakan ke nomor HP (${total.named} memakai nama buku alamat), ${total.failed} gagal, ${remaining} LID masih tanpa nomor HP.`);
    }
    return res.redirect(redirectUrl);
  } catch (err) {
    logger.error('[contactPages.refreshContactNames]', err);
    next(err);
  }
};
