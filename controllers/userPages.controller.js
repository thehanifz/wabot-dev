'use strict';
const { WhatsAppAccount, OutgoingMessage, Message, User, AgentConfig, sequelize } = require('../models');
const { Op } = require('sequelize');
const { generateSessionId } = require('../services/session-id.service');
const { generatePlainApiKey } = require('../services/api-auth.helper');
const { resolveMany, composeMessageLabel, lookupLabel } = require('../services/contact-resolver');
const BaileysService = require('../services/baileys.service');
const logger = require('../config/logger');
const PAGE_SIZE = 20;

// ─── GET /users/devices ───────────────────────────────────────────────────────
exports.getDevices = async (req, res, next) => {
  try {
    const devices = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      include: [{
        model: AgentConfig,
        attributes: ['isEnabled', 'routingMode'],
        required: false,
      }],
      order: [['createdAt', 'DESC']]
    });
    const sessionLimit = req.user.sessionLimit ?? 1;
    res.render('user-devices', {
      title: 'My Devices',
      user: req.user,
      devices,
      canAddAccount: devices.length < sessionLimit,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[userPages.getDevices]', err);
    next(err);
  }
};

// ─── GET /users/devices/new ───────────────────────────────────────────────────
exports.getDevicesNew = async (req, res, next) => {
  try {
    // Cek apakah user sudah melebihi batas device (jika ada limit)
    const deviceCount = await WhatsAppAccount.count({
      where: { userId: req.user.id }
    });
    const sessionLimit = req.user.sessionLimit ?? 1;

    res.render('user-devices-new', {
      title: 'Add Device',
      user: req.user,
      deviceCount,
      sessionLimit,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[userPages.getDevicesNew]', err);
    next(err);
  }
};

// ─── POST /users/devices ──────────────────────────────────────────────────────
exports.createDevice = async (req, res, next) => {
  try {
    const { name } = req.body || {};

    if (typeof name !== 'string' || !name.trim()) {
      req.flash('error_msg', 'Nama device wajib diisi.');
      return res.redirect('/users/devices/new');
    }

    const safeName = name.trim().replace(/[<>"'&]/g, '').slice(0, 100);
    if (!safeName) {
      req.flash('error_msg', 'Nama device tidak valid.');
      return res.redirect('/users/devices/new');
    }

    const sessionLimit = req.user.sessionLimit ?? 1;

    const created = await sequelize.transaction(async (t) => {
      const deviceCount = await WhatsAppAccount.count({
        where: { userId: req.user.id },
        transaction: t,
      });
      if (deviceCount >= sessionLimit) {
        return false;
      }

      const sessionId = await generateSessionId();
      const plainApiKey = generatePlainApiKey();

      await WhatsAppAccount.create({
        userId: req.user.id,
        name:   safeName,
        sessionId,
        apiKey: plainApiKey, // Model setter encrypts once
        status: 'disconnected',
        allowMedia: false,
      }, { transaction: t });
      return true;
    });

    if (!created) {
      req.flash('error_msg', `Anda sudah mencapai batas maksimal ${sessionLimit} device. Hubungi admin untuk menambah kuota.`);
      return res.redirect('/users/devices/new');
    }

    req.flash('success_msg', `Device "${safeName}" berhasil ditambahkan. Silakan connect untuk mulai menggunakan.`);
    return res.redirect('/users/devices');
  } catch (err) {
    logger.error('[userPages.createDevice]', err);
    req.flash('error_msg', 'Terjadi kesalahan saat menambahkan device.');
    return res.redirect('/users/devices/new');
  }
};

// ─── GET /users/activity ──────────────────────────────────────────────────────
// B-07/B-12: feed pesan masuk + keluar (dengan isi) + peristiwa device,
// dengan filter tipe dan pagination 20/halaman.
const ACTIVITY_PAGE_SIZE = 20;
exports.getActivity = async (req, res, next) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const requestedType = req.query.type || '';
    const typeFilter = ['incoming', 'outgoing', 'system'].includes(requestedType) ? requestedType : '';

    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id', 'name', 'sessionId', 'status', 'lastConnectedAt', 'updatedAt']
    });
    const accountIds = userAccounts.map(a => a.id);

    // Peristiwa device (diturunkan dari data akun — tanpa tabel/event baru):
    // satu peristiwa terakhir per device dari status + lastConnectedAt/updatedAt.
    const systemEvents = userAccounts.map((acc) => {
      const status = acc.status || 'disconnected';
      if (status === 'connected') {
        return {
          type: 'system',
          data: {
            kind: 'device_connected',
            deviceName: acc.name,
            message: `Device "${acc.name}" terhubung`,
          },
          createdAt: acc.lastConnectedAt || acc.updatedAt,
        };
      }
      if (status === 'connecting' || status === 'qr-code') {
        return {
          type: 'system',
          data: {
            kind: 'device_connecting',
            deviceName: acc.name,
            message: `Device "${acc.name}" sedang menghubungkan…`,
          },
          createdAt: acc.updatedAt,
        };
      }
      if (acc.lastConnectedAt) {
        return {
          type: 'system',
          data: {
            kind: 'device_disconnected',
            deviceName: acc.name,
            message: `Device "${acc.name}" terputus`,
          },
          createdAt: acc.lastConnectedAt,
        };
      }
      return null;
    }).filter(Boolean);

    // Total untuk pagination (per tipe, supaya filter konsisten)
    const [outgoingTotal, incomingTotal] = await Promise.all([
      OutgoingMessage.count({ where: { accountId: { [Op.in]: accountIds } } }),
      Message.count({ where: { accountId: { [Op.in]: accountIds } } }),
    ]);
    const systemTotal = systemEvents.length;
    let totalCount = outgoingTotal + incomingTotal + systemTotal;
    if (typeFilter === 'outgoing') totalCount = outgoingTotal;
    if (typeFilter === 'incoming') totalCount = incomingTotal;
    if (typeFilter === 'system') totalCount = systemTotal;

    const totalPages = Math.min(100, Math.ceil(totalCount / ACTIVITY_PAGE_SIZE));
    const page = totalPages ? Math.min(requestedPage, totalPages) : 1;
    // Ambil jendela per tipe selebar halaman yang diminta, supaya gabungan
    // yang diurutkan tetap benar sampai halaman aktif.
    const perTypeLimit = page * ACTIVITY_PAGE_SIZE;

    const outgoing = typeFilter === 'incoming' || typeFilter === 'system' ? [] : await OutgoingMessage.findAll({
      where: { accountId: { [Op.in]: accountIds } },
      include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'] }],
      order: [['createdAt', 'DESC']],
      limit: perTypeLimit
    });

    const incoming = typeFilter === 'outgoing' || typeFilter === 'system' ? [] : await Message.findAll({
      where: { accountId: { [Op.in]: accountIds } },
      include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'] }],
      order: [['createdAt', 'DESC']],
      limit: perTypeLimit
    });

    const feed = [
      ...outgoing.map(m => ({ type: 'outgoing', data: m, createdAt: m.createdAt })),
      ...incoming.map(m => ({ type: 'incoming', data: m, createdAt: m.createdAt })),
      ...(typeFilter === '' || typeFilter === 'system' ? systemEvents : []),
    ]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice((page - 1) * ACTIVITY_PAGE_SIZE, page * ACTIVITY_PAGE_SIZE);

    // Standarisasi nama: ganti JID mentah dengan label kontak
    // ("Nama Grup — Nama Pengirim" untuk pesan grup, nama/nomor untuk lainnya).
    // JID mentah tetap disimpan di displayTitle (tooltip) supaya tidak ada info hilang.
    const labelEntries = [];
    feed.forEach((item) => {
      if (item.type === 'incoming') {
        const d = item.data;
        if (d.groupId) labelEntries.push({ jid: d.groupId, accountId: d.accountId });
        const senderKey = d.senderId || d.from;
        if (senderKey) labelEntries.push({ jid: senderKey, accountId: d.accountId, senderName: d.senderName });
      } else if (item.type === 'outgoing') {
        labelEntries.push({ jid: item.data.recipient, accountId: item.data.accountId });
      }
    });
    const labels = await resolveMany(
      labelEntries,
      req.user.id,
      (accountId) => BaileysService.getSocket(accountId)
    );
    feed.forEach((item) => {
      if (item.type === 'incoming') {
        const { label, title } = composeMessageLabel(item.data, labels);
        item.displayLabel = label;
        item.displayTitle = title;
      } else if (item.type === 'outgoing') {
        const resolved = lookupLabel(labels, item.data.accountId, item.data.recipient);
        item.displayLabel = resolved ? resolved.label : item.data.recipient;
        item.displayTitle = resolved ? resolved.title : item.data.recipient;
      }
    });

    const paginationPages = [];
    const visiblePages = [...new Set([1, page - 1, page, page + 1, totalPages])]
      .filter(number => number >= 1 && number <= totalPages)
      .sort((a, b) => a - b);
    visiblePages.forEach((number, index) => {
      if (index > 0 && number - visiblePages[index - 1] > 1) paginationPages.push('ellipsis');
      paginationPages.push(number);
    });

    res.render('user-activity', {
      title: 'Activity',
      user: req.user,
      feed,
      currentPage: page,
      totalPages,
      totalCount,
      pageSize: ACTIVITY_PAGE_SIZE,
      paginationPages,
      filterType: typeFilter,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[userPages.getActivity]', err);
    next(err);
  }
};

// ─── GET /users/profile ───────────────────────────────────────────────────────
exports.getProfile = async (req, res, next) => {
  try {
    const userData = await User.findByPk(req.user.id);
    res.render('user-profile', {
      title: 'Profile',
      user: req.user,
      userData,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[userPages.getProfile]', err);
    next(err);
  }
};
