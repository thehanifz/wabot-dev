'use strict';
const { WhatsAppAccount, OutgoingMessage, Message, User, Setting, sequelize } = require('../models');
const { Op } = require('sequelize');
const logger = require('../config/logger');
const { initSettings, getSetting } = require('../services/setting.service');
const { escapeSqlLike } = require('../services/media-response.helper');

const PAGE_SIZE_DEVICES = 20;
const PAGE_SIZE_LOGS = 50;

const getSafeAgentProcessManager = () => {
  try {
    return require('../services/agent/agent-process.manager');
  } catch (_) {
    return null;
  }
};

// Metadata ramah admin & batas angka untuk Platform Settings
const SETTING_METADATA = {
  agent_global_enabled: {
    label: 'Aktifkan AI Agent Secara Global',
    description: 'Sakelar utama AI Agent seluruh platform. Jika dimatikan, semua proses AI Agent aktif akan dihentikan.',
  },
  agent_idle_timeout_minutes: {
    label: 'Idle Timeout AI Agent (Menit)',
    description: 'Durasi tanpa aktivitas sebelum proses AI Agent dihentikan otomatis untuk menghemat memori.',
    min: 1,
    max: 1440,
  },
  agent_max_concurrent_processes: {
    label: 'Maksimal Proses AI Agent Bersamaan',
    description: 'Batas maksimal proses AI Agent yang boleh berjalan serentak di server.',
    min: 1,
    max: 50,
  },
};

// ─── GET /admin/devices ──────────────────────────────────────────────────────
exports.getDevices = async (req, res, next) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const rawStatus = typeof req.query.status === 'string' ? req.query.status : '';
    const filterStatus = ['connected', 'disconnected', 'connecting', 'qr-code'].includes(rawStatus) ? rawStatus : '';
    const rawUserId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    const filterUserId = /^\d+$/.test(rawUserId) ? rawUserId : '';
    const filterQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const where = {};
    if (filterStatus) where.status = filterStatus;
    if (filterUserId) where.userId = parseInt(filterUserId, 10);
    if (filterQ) {
      const safeQ = escapeSqlLike(filterQ);
      where[Op.or] = [
        { name: { [Op.iLike]: `%${safeQ}%` } },
        { sessionId: { [Op.iLike]: `%${safeQ}%` } },
        { phoneNumber: { [Op.iLike]: `%${safeQ}%` } },
      ];
    }

    const totalCount = await WhatsAppAccount.count({ where });
    const totalPages = Math.ceil(totalCount / PAGE_SIZE_DEVICES);
    const page = totalPages ? Math.min(requestedPage, totalPages) : 1;

    const devices = await WhatsAppAccount.findAll({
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
      totalPages,
      totalCount,
      filterStatus,
      filterUserId,
      filterQ,
      csrfToken: req.csrfToken(),
    });
  } catch (err) {
    logger.error('[adminPages.getDevices]', err);
    next(err);
  }
};

// ─── GET /admin/logs ─────────────────────────────────────────────────────────
exports.getLogs = async (req, res, next) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const page = Math.min(requestedPage, 50);
    const filterType = ['outgoing', 'incoming'].includes(req.query.type) ? req.query.type : '';
    const rawStatus = typeof req.query.status === 'string' ? req.query.status : '';
    const filterStatus = ['pending', 'sent', 'failed', 'received'].includes(rawStatus) ? rawStatus : '';
    const filterQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    // Tentukan sumber query berdasarkan kombinasi tipe & status agar tidak bocor
    const includeOutgoing = filterType !== 'incoming' && filterStatus !== 'received';
    const includeIncoming = filterType !== 'outgoing' && !['pending', 'sent', 'failed'].includes(filterStatus);

    const outgoingWhere = {};
    if (['pending', 'sent', 'failed'].includes(filterStatus)) {
      outgoingWhere.status = filterStatus;
    }
    if (filterQ) {
      const safeQ = escapeSqlLike(filterQ);
      outgoingWhere[Op.or] = [
        { recipient: { [Op.iLike]: `%${safeQ}%` } },
        { errorMessage: { [Op.iLike]: `%${safeQ}%` } },
      ];
    }

    const incomingWhere = {};
    if (filterQ) {
      const safeQ = escapeSqlLike(filterQ);
      incomingWhere[Op.or] = [
        { from: { [Op.iLike]: `%${safeQ}%` } },
        { to: { [Op.iLike]: `%${safeQ}%` } },
        { content: { [Op.iLike]: `%${safeQ}%` } },
      ];
    }

    const fetchLimit = page * PAGE_SIZE_LOGS + 1;

    const [outgoing, incoming] = await Promise.all([
      includeOutgoing
        ? OutgoingMessage.findAll({
            where: outgoingWhere,
            include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'], include: [{ model: User, attributes: ['name', 'email'] }] }],
            order: [['createdAt', 'DESC']],
            limit: fetchLimit,
          })
        : [],
      includeIncoming
        ? Message.findAll({
            where: incomingWhere,
            include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'], include: [{ model: User, attributes: ['name', 'email'] }] }],
            order: [['createdAt', 'DESC']],
            limit: fetchLimit,
          })
        : [],
    ]);

    const merged = [
      ...outgoing.map((m) => {
        let parsed = {};
        try {
          parsed = typeof m.payload === 'string' ? JSON.parse(m.payload) : (m.payload || {});
        } catch (_) { }
        const textPreview = (parsed.text || parsed.message || (parsed.media ? `[${parsed.media.type || 'media'}]` : '')).trim();
        return {
          type: 'outgoing',
          data: m,
          preview: textPreview,
          createdAt: m.createdAt,
        };
      }),
      ...incoming.map((m) => ({
        type: m.direction === 'outgoing' ? 'outgoing' : 'incoming',
        data: m,
        preview: (m.content || (m.type && m.type !== 'text' ? `[${m.type}]` : '')).trim(),
        createdAt: m.createdAt,
      })),
    ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const offset = (page - 1) * PAGE_SIZE_LOGS;
    const logs = merged.slice(offset, offset + PAGE_SIZE_LOGS);
    const hasNextPage = merged.length > offset + PAGE_SIZE_LOGS;

    res.render('admin-logs', {
      title: 'System Logs',
      user: req.user,
      logs,
      currentPage: page,
      hasNextPage,
      filterType,
      filterStatus,
      filterQ,
      csrfToken: req.csrfToken(),
    });
  } catch (err) {
    logger.error('[adminPages.getLogs]', err);
    next(err);
  }
};

// ─── GET /admin/settings ─────────────────────────────────────────────────────
exports.getSettings = async (req, res, next) => {
  try {
    const allSettings = await Setting.findAll({ order: [['group', 'ASC'], ['key', 'ASC']] });

    const grouped = allSettings.reduce((acc, s) => {
      const g = s.group || 'general';
      if (!acc[g]) acc[g] = [];
      const meta = SETTING_METADATA[s.key] || {};
      acc[g].push({
        ...s.toJSON(),
        label: meta.label || s.key,
        description: meta.description || `Tipe: ${s.type}`,
        min: meta.min,
        max: meta.max,
      });
      return acc;
    }, {});

    const mgr = getSafeAgentProcessManager();
    const activeAgentProcesses = mgr && typeof mgr.getStatusSnapshot === 'function'
      ? mgr.getStatusSnapshot()
      : [];

    res.render('admin-settings', {
      title: 'Platform Settings',
      user: req.user,
      grouped,
      activeAgentProcesses,
      csrfToken: req.csrfToken(),
    });
  } catch (err) {
    logger.error('[adminPages.getSettings]', err);
    next(err);
  }
};

// ─── POST /admin/settings ────────────────────────────────────────────────────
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
            throw new Error(`Nilai setting "${SETTING_METADATA[key]?.label || key}" harus berupa angka.`);
          }
          const numVal = Number(strVal);
          const meta = SETTING_METADATA[key];
          if (meta && typeof meta.min === 'number' && numVal < meta.min) {
            throw new Error(`Nilai "${meta.label}" minimal adalah ${meta.min}.`);
          }
          if (meta && typeof meta.max === 'number' && numVal > meta.max) {
            throw new Error(`Nilai "${meta.label}" maksimal adalah ${meta.max}.`);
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
    if (getSetting('agent_global_enabled', true) === false) {
      const mgr = getSafeAgentProcessManager();
      if (mgr && typeof mgr.killAll === 'function') {
        await mgr.killAll();
      }
    }
    req.flash('success_msg', 'Pengaturan platform berhasil disimpan.');
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error('[adminPages.updateSettings]', err);
    req.flash('error_msg', err.message || 'Terjadi kesalahan saat menyimpan pengaturan.');
    res.redirect('/admin/settings');
  }
};
