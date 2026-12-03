'use strict';
const { WhatsAppAccount, OutgoingMessage, Message, User, Setting, sequelize } = require('../models');
const logger = require('../config/logger');
const { initSettings } = require('../services/setting.service');
const PAGE_SIZE_DEVICES = 20;
const PAGE_SIZE_LOGS = 50;

// ─── GET /admin/devices ───────────────────────────────────────────────────────────────────────────
exports.getDevices = async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const rawStatus = typeof req.query.status === 'string' ? req.query.status : '';
    const filterStatus = ['connected', 'disconnected', 'connecting', 'qr-code'].includes(rawStatus) ? rawStatus : '';
    const rawUserId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    const filterUserId = /^\d+$/.test(rawUserId) ? rawUserId : '';

    const where = {};
    if (filterStatus) where.status = filterStatus;
    if (filterUserId) where.userId = parseInt(filterUserId, 10);

    const { count, rows: devices } = await WhatsAppAccount.findAndCountAll({
      where,
      include: [{ model: User, attributes: ['id', 'name', 'email'] }],
      order: [['createdAt', 'DESC']],
      limit: PAGE_SIZE_DEVICES,
      offset: (page - 1) * PAGE_SIZE_DEVICES
    });

    const allUsers = await User.findAll({ attributes: ['id', 'name', 'email'], order: [['name', 'ASC']] });

    res.render('admin-devices', {
      title: 'All Devices',
      user: req.user,
      devices,
      allUsers,
      currentPage: page,
      totalPages: Math.ceil(count / PAGE_SIZE_DEVICES),
      totalCount: count,
      filterStatus,
      filterUserId,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[adminPages.getDevices]', err);
    next(err);
  }
};

// ─── GET /admin/logs ─────────────────────────────────────────────────────────────────────────────
exports.getLogs = async (req, res, next) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const page = Math.min(requestedPage, 50);
    const filterType = ['outgoing', 'incoming'].includes(req.query.type) ? req.query.type : '';
    const rawStatus = typeof req.query.status === 'string' ? req.query.status : '';
    const filterStatus = ['pending', 'sent', 'failed'].includes(rawStatus) ? rawStatus : '';

    const outgoingWhere = {};
    if (filterStatus) outgoingWhere.status = filterStatus;

    const perTypeLimit = page * PAGE_SIZE_LOGS;

    const outgoing = filterType !== 'incoming' ? await OutgoingMessage.findAll({
      where: outgoingWhere,
      include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'], include: [{ model: User, attributes: ['name', 'email'] }] }],
      order: [['createdAt', 'DESC']],
      limit: perTypeLimit
    }) : [];

    const incoming = filterType !== 'outgoing' ? await Message.findAll({
      include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'], include: [{ model: User, attributes: ['name', 'email'] }] }],
      order: [['createdAt', 'DESC']],
      limit: perTypeLimit
    }) : [];

    const logs = [
      ...outgoing.map(m => ({ type: 'outgoing', data: m, createdAt: m.createdAt })),
      ...incoming.map(m => ({ type: 'incoming', data: m, createdAt: m.createdAt }))
    ]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice((page - 1) * PAGE_SIZE_LOGS, page * PAGE_SIZE_LOGS);

    res.render('admin-logs', {
      title: 'System Logs',
      user: req.user,
      logs,
      currentPage: page,
      filterType,
      filterStatus,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[adminPages.getLogs]', err);
    next(err);
  }
};

// ─── GET /admin/settings ──────────────────────────────────────────────────────────────────────────
exports.getSettings = async (req, res, next) => {
  try {
    const allSettings = await Setting.findAll({ order: [['group', 'ASC'], ['key', 'ASC']] });

    const grouped = allSettings.reduce((acc, s) => {
      const g = s.group || 'general';
      if (!acc[g]) acc[g] = [];
      acc[g].push(s);
      return acc;
    }, {});

    res.render('admin-settings', {
      title: 'Platform Settings',
      user: req.user,
      grouped,
      csrfToken: req.csrfToken(),
      messages: req.flash()
    });
  } catch (err) {
    logger.error('[adminPages.getSettings]', err);
    next(err);
  }
};

// ─── POST /admin/settings ────────────────────────────────────────────────────────────────────────
exports.updateSettings = async (req, res, next) => {
  try {
    const updates = req.body && typeof req.body === 'object' ? req.body : {};
    const existingSettings = await Setting.findAll();
    const settingByKey = new Map(existingSettings.map(s => [s.key, s]));

    await sequelize.transaction(async (t) => {
      for (const [key, settingRow] of settingByKey.entries()) {
        if (settingRow.type === 'boolean') {
          if (key in updates) {
            const val = String(updates[key]) === 'true' || String(updates[key]) === 'on';
            await settingRow.update({ value: val ? 'true' : 'false' }, { transaction: t });
          } else if (`${key}__off` in updates) {
            await settingRow.update({ value: 'false' }, { transaction: t });
          }
          continue;
        }

        if (!(key in updates)) continue;
        const raw = updates[key];
        if (typeof raw === 'object' && raw !== null) continue;

        if (settingRow.type === 'number') {
          const strVal = String(raw).trim();
          if (!/^-?\d+(\.\d+)?$/.test(strVal)) {
            throw new Error(`Nilai setting "${key}" harus berupa angka.`);
          }
          await settingRow.update({ value: strVal }, { transaction: t });
        } else if (settingRow.type === 'json') {
          JSON.parse(String(raw));
          await settingRow.update({ value: String(raw) }, { transaction: t });
        } else {
          await settingRow.update({ value: String(raw) }, { transaction: t });
        }
      }
    });

    await initSettings();
    req.flash('success_msg', 'Pengaturan berhasil disimpan.');
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error('[adminPages.updateSettings]', err);
    req.flash('error_msg', err.message || 'Terjadi kesalahan saat menyimpan pengaturan.');
    res.redirect('/admin/settings');
  }
};
