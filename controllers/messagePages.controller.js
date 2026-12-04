'use strict';

const multer = require('multer');
const { Op } = require('sequelize');
const { WhatsAppAccount, OutgoingMessage, Message, Contact, AgentConfig, AgentSession, sequelize } = require('../models');
const BaileysService = require('../services/baileys.service');
const agentProcessManager = require('../services/agent/agent-process.manager');
const logger = require('../config/logger');
const { resolveMany, lookupLabel } = require('../services/contact-resolver');
const { escapeSqlLike } = require('../services/media-response.helper');
const { getSafeRedirectTarget } = require('../services/url-validator.service');

const expectsJson = (req) => Boolean(
  req.xhr || (req.headers?.accept && String(req.headers.accept).includes('application/json'))
);
const { buildDeduplicatedContactWhere } = require('../services/contact.service');
const {
  DEFAULT_MAX_SIZE_MB,
  DEFAULT_ALLOWED_MIMETYPES,
  validateUploadedMediaForAccount,
} = require('../services/media-upload.helper');
const {
  MAX_BLAST_RECIPIENTS,
  normalizeRecipientToJid,
  parseRecipientsInput,
  applyNameTemplate,
} = require('../services/recipient.helper');

const PAGE_SIZE = 20;
const MAX_MEDIA_BLAST_RECIPIENTS = 50;
const MAX_WEB_UPLOAD_BYTES = Math.max(DEFAULT_MAX_SIZE_MB, 20) * 1024 * 1024;

const webMediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_WEB_UPLOAD_BYTES, files: 1 },
}).single('mediaFile');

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

// ─── GET /users/messages ──────────────────────────────────────────────────────
exports.getMessages = async (req, res, next) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const requestedStatus = typeof req.query.status === 'string' ? req.query.status : '';
    const status = ['pending', 'sent', 'failed'].includes(requestedStatus) ? requestedStatus : '';
    const q = (typeof req.query.q === 'string' ? req.query.q : '').trim();

    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id', 'name', 'sessionId', 'status', 'allowMedia', 'maxFileSize', 'allowedMimeTypes'],
      order: [['createdAt', 'ASC']],
    });
    const accountIds = userAccounts.map((a) => a.id);

    const requestedAccount = typeof req.query.account === 'string' ? req.query.account : '';
    const parsedAccountId = /^\d+$/.test(requestedAccount) ? parseInt(requestedAccount, 10) : null;
    const filterAccountId = parsedAccountId !== null && accountIds.includes(parsedAccountId) ? parsedAccountId : '';

    const kpiCounts = { sent: 0, pending: 0, failed: 0, total: 0 };
    if (accountIds.length > 0) {
      const kpiWhere = { accountId: filterAccountId !== '' ? filterAccountId : { [Op.in]: accountIds } };
      const kpiRows = await OutgoingMessage.findAll({
        where: kpiWhere,
        attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'cnt']],
        group: ['status'],
        raw: true,
      });
      for (const row of kpiRows) {
        const cnt = parseInt(row.cnt, 10) || 0;
        if (row.status === 'sent' || row.status === 'pending' || row.status === 'failed') {
          kpiCounts[row.status] = cnt;
        }
        kpiCounts.total += cnt;
      }
    }

    const where = { accountId: { [Op.in]: accountIds } };
    if (status) where.status = status;
    if (filterAccountId !== '') where.accountId = filterAccountId;
    if (q) {
      const safeQ = escapeSqlLike(q);
      where[Op.or] = [
        { recipient: { [Op.iLike]: `%${safeQ}%` } },
        { payload: { [Op.iLike]: `%${safeQ}%` } },
      ];
    }

    const count = accountIds.length > 0 ? await OutgoingMessage.count({ where }) : 0;
    const totalPages = Math.ceil(count / PAGE_SIZE);
    const page = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const outgoingMessages = accountIds.length > 0
      ? await OutgoingMessage.findAll({
        where,
        include: [{ model: WhatsAppAccount, attributes: ['name', 'sessionId'] }],
        order: [['createdAt', 'DESC']],
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      })
      : [];

    const rawAgentSessions = accountIds.length > 0 && req.user?.canUseAgent
      ? await AgentSession.findAll({
        where: {
          whatsappAccountId: { [Op.in]: filterAccountId !== '' ? [filterAccountId] : accountIds },
          remoteJid: { [Op.ne]: '__account__' },
        },
        order: [['lastActiveAt', 'DESC']],
        limit: 20,
        raw: true,
      })
      : [];

    const resolveTargets = [
      ...outgoingMessages.map((m) => ({ jid: m.recipient, accountId: m.accountId })),
      ...rawAgentSessions.map((s) => ({ jid: s.remoteJid, accountId: s.whatsappAccountId })),
    ];

    const recipientLabels = await resolveMany(
      resolveTargets,
      req.user.id,
      (accountId) => BaileysService.getSocket(accountId)
    );
    const messageLabels = new Map();
    outgoingMessages.forEach((m) => {
      const resolved = lookupLabel(recipientLabels, m.accountId, m.recipient);
      messageLabels.set(m.id, resolved || { label: m.recipient, title: m.recipient, raw: m.recipient });
    });

    const nowMs = Date.now();
    const accountNameById = new Map(userAccounts.map((a) => [a.id, a.name]));
    const pausedKeys = new Set();
    const agentSessions = rawAgentSessions.map((s) => {
      const isPaused = Boolean(s.pausedUntil && new Date(s.pausedUntil).getTime() > nowMs);
      if (isPaused) pausedKeys.add(`${s.whatsappAccountId}:${s.remoteJid}`);
      const resolved = lookupLabel(recipientLabels, s.whatsappAccountId, s.remoteJid);
      return {
        ...s,
        isPaused,
        accountName: accountNameById.get(s.whatsappAccountId) || `Device #${s.whatsappAccountId}`,
        label: resolved?.label || s.remoteJid,
      };
    });

    res.render('user-messages', {
      title: 'Messages',
      user: req.user,
      outgoingMessages,
      messageLabels,
      agentSessions,
      pausedKeys,
      userAccounts,
      kpiCounts,
      currentPage: page,
      totalPages,
      totalCount: count,
      pageSize: PAGE_SIZE,
      paginationPages: buildPagination(page, totalPages),
      filterStatus: status,
      filterAccountId,
      filterQ: q,
      defaultMaxSizeMb: DEFAULT_MAX_SIZE_MB,
      defaultAllowedMimeTypes: DEFAULT_ALLOWED_MIMETYPES,
      maxBlastRecipients: MAX_BLAST_RECIPIENTS,
      maxMediaBlastRecipients: MAX_MEDIA_BLAST_RECIPIENTS,
      csrfToken: req.csrfToken(),
      messages: req.flash(),
    });
  } catch (err) {
    logger.error('[messagePages.getMessages]', err);
    next(err);
  }
};

// ─── GET /users/messages/contacts?device=<id> ────────────────────────────────
exports.getDeviceContactsJson = async (req, res) => {
  try {
    const rawDevice = typeof req.query.device === 'string' ? req.query.device.trim() : '';
    if (!/^\d+$/.test(rawDevice)) {
      return res.status(400).json({ error: 'ID device tidak valid.' });
    }
    const accountId = parseInt(rawDevice, 10);
    const account = await WhatsAppAccount.findOne({
      where: { id: accountId, userId: req.user.id },
      attributes: ['id', 'name', 'status', 'allowMedia', 'maxFileSize', 'allowedMimeTypes'],
    });
    if (!account) {
      return res.status(404).json({ error: 'Device tidak ditemukan.' });
    }

    const where = buildDeduplicatedContactWhere(account.id);
    const q = (typeof req.query.q === 'string' ? req.query.q : '').trim();
    if (q) {
      const safeQ = escapeSqlLike(q);
      where[Op.or] = [
        { name: { [Op.iLike]: `%${safeQ}%` } },
        { jid: { [Op.iLike]: `%${safeQ}%` } },
        { phone: { [Op.iLike]: `%${safeQ}%` } },
      ];
    }

    const contacts = await Contact.findAll({
      where,
      attributes: ['jid', 'name', 'phone', 'type'],
      order: [
        [sequelize.literal("LOWER(NULLIF(TRIM(\"name\"), '')) ASC NULLS LAST")],
        ['jid', 'ASC'],
      ],
      limit: 2000,
      raw: true,
    });

    return res.json({
      account: {
        id: account.id,
        name: account.name,
        status: account.status,
        allowMedia: account.allowMedia,
        maxFileSize: account.maxFileSize || DEFAULT_MAX_SIZE_MB,
        allowedMimeTypes: (account.allowedMimeTypes && account.allowedMimeTypes.length > 0)
          ? account.allowedMimeTypes
          : DEFAULT_ALLOWED_MIMETYPES,
      },
      contacts,
    });
  } catch (err) {
    logger.error('[messagePages.getDeviceContactsJson]', err);
    return res.status(500).json({ error: 'Gagal memuat kontak device.' });
  }
};

// ─── GET /users/messages/statuses?ids=1,2,3&account= ──────────────────────────
exports.getMessageStatusesJson = async (req, res) => {
  try {
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
    const ids = [...new Set(
      rawIds.split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s))
        .map((s) => parseInt(s, 10))
    )].slice(0, 50);

    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id'],
      raw: true,
    });
    const accountIds = userAccounts.map((a) => a.id);

    const requestedAccount = typeof req.query.account === 'string' ? req.query.account : '';
    const parsedAccountId = /^\d+$/.test(requestedAccount) ? parseInt(requestedAccount, 10) : null;
    const filterAccountId = parsedAccountId !== null && accountIds.includes(parsedAccountId) ? parsedAccountId : '';

    const kpiCounts = { sent: 0, pending: 0, failed: 0, total: 0 };
    let messages = [];

    if (accountIds.length > 0) {
      const kpiWhere = { accountId: filterAccountId !== '' ? filterAccountId : { [Op.in]: accountIds } };
      const kpiRows = await OutgoingMessage.findAll({
        where: kpiWhere,
        attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'cnt']],
        group: ['status'],
        raw: true,
      });
      for (const row of kpiRows) {
        const cnt = parseInt(row.cnt, 10) || 0;
        if (row.status === 'sent' || row.status === 'pending' || row.status === 'failed') {
          kpiCounts[row.status] = cnt;
        }
        kpiCounts.total += cnt;
      }

      if (ids.length > 0) {
        messages = await OutgoingMessage.findAll({
          where: { id: { [Op.in]: ids }, accountId: { [Op.in]: accountIds } },
          attributes: ['id', 'accountId', 'status', 'errorMessage'],
          raw: true,
        });
      }
    }

    return res.json({ messages, kpiCounts });
  } catch (err) {
    logger.error('[messagePages.getMessageStatusesJson]', err);
    return res.status(500).json({ error: 'Gagal memeriksa status pesan.' });
  }
};

// ─── POST /users/messages/send (Single & Blast) ───────────────────────────────
exports.sendMessage = (req, res, next) => {
  webMediaUpload(req, res, async (uploadErr) => {
    if (uploadErr) {
      const msg = uploadErr.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran file melebihi batas unggahan sistem.'
        : 'Gagal memproses file lampiran.';
      req.flash('error_msg', msg);
      return res.redirect('/users/messages');
    }

    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const rawAccountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
      if (!/^\d+$/.test(rawAccountId)) {
        req.flash('error_msg', 'Pilih device pengirim terlebih dahulu.');
        return res.redirect('/users/messages');
      }

      const account = await WhatsAppAccount.findOne({
        where: { id: parseInt(rawAccountId, 10), userId: req.user.id },
      });
      if (!account) {
        req.flash('error_msg', 'Device tidak ditemukan.');
        return res.redirect('/users/messages');
      }

      const text = typeof body.text === 'string' ? body.text.trim() : '';
      const file = req.file || null;

      if (!text && !file) {
        req.flash('error_msg', 'Isi pesan teks atau lampirkan media wajib diisi.');
        return res.redirect('/users/messages');
      }

      let mediaPayload = null;
      if (file) {
        const validation = await validateUploadedMediaForAccount(account, file);
        if (!validation.ok) {
          req.flash('error_msg', validation.error);
          return res.redirect('/users/messages');
        }
        mediaPayload = {
          data: file.buffer.toString('base64'),
          mimetype: validation.actualMimeType,
          fileName: file.originalname || 'attachment',
          type: validation.mediaType,
        };
      }

      const maxAllowed = mediaPayload ? MAX_MEDIA_BLAST_RECIPIENTS : MAX_BLAST_RECIPIENTS;
      const { validJids, invalidEntries, overflowCount } = parseRecipientsInput({
        selectedJids: body.selectedJids,
        rawManualInput: body.manualRecipients,
        max: maxAllowed,
      });

      if (validJids.length === 0) {
        req.flash('error_msg', 'Masukkan atau pilih minimal 1 nomor tujuan/kontak yang valid.');
        return res.redirect('/users/messages');
      }

      const rawDelaySec = typeof body.delaySeconds === 'string' ? body.delaySeconds.trim() : '0';
      const delaySec = ['0', '3', '5', '10'].includes(rawDelaySec) ? parseInt(rawDelaySec, 10) : 0;
      const delayMs = validJids.length > 1 && delaySec > 0 ? delaySec * 1000 : 0;

      const usesNameTemplate = text && /\{nama\}/i.test(text);
      const nameFallback = typeof body.nameFallback === 'string' ? body.nameFallback.trim().slice(0, 40) : '';
      const nameByJid = new Map();

      if (usesNameTemplate) {
        const contactRows = await Contact.findAll({
          where: { accountId: account.id, jid: { [Op.in]: validJids } },
          attributes: ['jid', 'name'],
          raw: true,
        });
        for (const row of contactRows) {
          if (row.name) nameByJid.set(row.jid, row.name);
        }
      }

      const rows = validJids.map((jid) => {
        const finalText = usesNameTemplate
          ? applyNameTemplate(text, nameByJid.get(jid) || null, nameFallback)
          : text;
        const payload = {
          text: finalText || null,
          media: mediaPayload,
        };
        if (delayMs > 0) payload.delayMs = delayMs;
        return {
          accountId: account.id,
          recipient: jid,
          payload,
          status: 'pending',
        };
      });

      await OutgoingMessage.bulkCreate(rows);

      const notes = [];
      if (invalidEntries.length > 0) {
        notes.push(`${invalidEntries.length} nomor tidak valid dilewati`);
      }
      if (overflowCount > 0) {
        notes.push(`${overflowCount} melebihi batas maksimal ${maxAllowed} penerima per kirim`);
      }
      if (account.status !== 'connected') {
        notes.push('device sedang tidak terhubung (pesan menunggu di antrean sampai online)');
      }

      const summaryNote = notes.length > 0 ? ` (${notes.join('; ')})` : '';
      req.flash('success_msg', `${rows.length} pesan ditambahkan ke antrean melalui "${account.name}"${summaryNote}.`);
      return res.redirect('/users/messages');
    } catch (err) {
      logger.error('[messagePages.sendMessage]', err);
      req.flash('error_msg', 'Terjadi kesalahan saat menjadwalkan pesan.');
      return res.redirect('/users/messages');
    }
  });
};

// ─── POST /users/messages/:id/retry ───────────────────────────────────────────
exports.retryMessage = async (req, res, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      req.flash('error_msg', 'ID pesan tidak valid.');
      return res.redirect('/users/messages');
    }
    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id'],
      raw: true,
    });
    const accountIds = userAccounts.map((a) => a.id);

    const msg = await OutgoingMessage.findOne({
      where: { id: parseInt(req.params.id, 10), accountId: { [Op.in]: accountIds } },
    });
    if (!msg) {
      req.flash('error_msg', 'Pesan tidak ditemukan.');
      return res.redirect('/users/messages');
    }
    if (msg.status !== 'failed') {
      req.flash('error_msg', 'Hanya pesan berstatus Failed yang dapat diulang.');
      return res.redirect('/users/messages');
    }

    await msg.update({ status: 'pending', errorMessage: null });
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, id: msg.id, status: 'pending' });
    }
    req.flash('success_msg', 'Pesan dimasukkan kembali ke antrean.');
    return res.redirect('/users/messages');
  } catch (err) {
    logger.error('[messagePages.retryMessage]', err);
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(500).json({ error: 'Gagal mengulang pesan.' });
    }
    next(err);
  }
};

// ─── POST /users/messages/:id/cancel ──────────────────────────────────────────
exports.cancelMessage = async (req, res, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: 'ID pesan tidak valid.' });
      }
      req.flash('error_msg', 'ID pesan tidak valid.');
      return res.redirect('/users/messages');
    }
    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id'],
      raw: true,
    });
    const accountIds = userAccounts.map((a) => a.id);

    const msg = await OutgoingMessage.findOne({
      where: { id: parseInt(req.params.id, 10), accountId: { [Op.in]: accountIds } },
    });
    if (!msg) {
      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.status(404).json({ error: 'Pesan tidak ditemukan.' });
      }
      req.flash('error_msg', 'Pesan tidak ditemukan.');
      return res.redirect('/users/messages');
    }
    if (msg.status !== 'pending') {
      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: 'Hanya pesan berstatus Pending yang dapat dibatalkan.' });
      }
      req.flash('error_msg', 'Hanya pesan berstatus Pending yang dapat dibatalkan.');
      return res.redirect('/users/messages');
    }

    await msg.destroy();
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, id: msg.id });
    }
    req.flash('success_msg', 'Antrean pesan dibatalkan.');
    return res.redirect('/users/messages');
  } catch (err) {
    logger.error('[messagePages.cancelMessage]', err);
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(500).json({ error: 'Gagal membatalkan pesan.' });
    }
    next(err);
  }
};

// ─── GET /users/messages/chats?account=&q= (Daftar percakapan ala WA Web) ─────
exports.getChatsJson = async (req, res) => {
  try {
    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      attributes: ['id', 'name', 'status', 'allowMedia', 'maxFileSize', 'allowedMimeTypes'],
      order: [['createdAt', 'ASC']],
      raw: true,
    });
    const accountIds = userAccounts.map((a) => a.id);
    if (accountIds.length === 0) {
      return res.json({ chats: [] });
    }

    const rawAccount = typeof req.query.account === 'string' ? req.query.account.trim() : '';
    const parsedAcc = /^\d+$/.test(rawAccount) ? parseInt(rawAccount, 10) : null;
    const targetIds = parsedAcc && accountIds.includes(parsedAcc) ? [parsedAcc] : accountIds;
    const q = (typeof req.query.q === 'string' ? req.query.q : '').trim().toLowerCase();

    const [recentMsgs, recentQueue, pausedSessions] = await Promise.all([
      Message.findAll({
        where: { accountId: { [Op.in]: targetIds } },
        attributes: ['id', 'accountId', 'direction', 'from', 'to', 'content', 'type', 'status', 'mediaUrl', 'timestamp', 'createdAt'],
        order: [['timestamp', 'DESC']],
        limit: 400,
        raw: true,
      }),
      OutgoingMessage.findAll({
        where: { accountId: { [Op.in]: targetIds } },
        attributes: ['id', 'accountId', 'recipient', 'payload', 'status', 'errorMessage', 'createdAt'],
        order: [['createdAt', 'DESC']],
        limit: 200,
        raw: true,
      }),
      AgentSession.findAll({
        where: {
          whatsappAccountId: { [Op.in]: targetIds },
          pausedUntil: { [Op.gt]: new Date() },
        },
        attributes: ['whatsappAccountId', 'remoteJid'],
        raw: true,
      }),
    ]);

    const pausedSet = new Set(pausedSessions.map((s) => `${s.whatsappAccountId}:${s.remoteJid}`));
    const accountMap = new Map(userAccounts.map((a) => [a.id, a]));
    const chatMap = new Map();

    const ensureChat = (accountId, jid) => {
      const key = `${accountId}:${jid}`;
      if (!chatMap.has(key)) {
        const acc = accountMap.get(accountId);
        chatMap.set(key, {
          key,
          accountId,
          accountName: acc?.name || `Device #${accountId}`,
          jid,
          lastText: '',
          lastTime: 0,
          lastDirection: 'incoming',
          lastStatus: null,
          pendingCount: 0,
          failedCount: 0,
          isPaused: pausedSet.has(key),
        });
      }
      return chatMap.get(key);
    };

    for (const m of recentMsgs) {
      const peerJid = m.direction === 'incoming' ? m.from : m.to;
      if (!peerJid || peerJid === 'status@broadcast' || peerJid === '__account__') continue;
      const entry = ensureChat(m.accountId, peerJid);
      const ts = new Date(m.timestamp || m.createdAt).getTime();
      if (ts >= entry.lastTime) {
        entry.lastTime = ts;
        entry.lastDirection = m.direction;
        entry.lastStatus = m.status;
        entry.lastText = m.content || (m.mediaUrl ? `[${m.type || 'Media'}]` : '—');
      }
    }

    for (const qm of recentQueue) {
      const peerJid = qm.recipient;
      if (!peerJid || peerJid === 'status@broadcast') continue;
      const entry = ensureChat(qm.accountId, peerJid);
      if (qm.status === 'pending') entry.pendingCount += 1;
      if (qm.status === 'failed') entry.failedCount += 1;

      if (qm.status !== 'sent') {
        const ts = new Date(qm.createdAt).getTime();
        let parsedPayload = {};
        try {
          parsedPayload = typeof qm.payload === 'string' ? JSON.parse(qm.payload) : (qm.payload || {});
        } catch (_) { }
        if (ts >= entry.lastTime) {
          entry.lastTime = ts;
          entry.lastDirection = 'outgoing';
          entry.lastStatus = qm.status;
          entry.lastText = parsedPayload.text || (parsedPayload.media ? `[${parsedPayload.media.type || 'Media'}]` : '—');
        }
      }
    }

    const rawChats = Array.from(chatMap.values());
    const labels = await resolveMany(
      rawChats.map((c) => ({ jid: c.jid, accountId: c.accountId })),
      req.user.id,
      (aid) => BaileysService.getSocket(aid)
    );

    const enriched = rawChats
      .map((c) => {
        const resolved = lookupLabel(labels, c.accountId, c.jid);
        return {
          ...c,
          label: resolved?.label || c.jid,
          phone: resolved?.phone || null,
          lastIso: c.lastTime ? new Date(c.lastTime).toISOString() : null,
        };
      })
      .filter((c) => {
        if (!q) return true;
        return (
          (c.label && c.label.toLowerCase().includes(q)) ||
          (c.jid && c.jid.toLowerCase().includes(q)) ||
          (c.phone && c.phone.toLowerCase().includes(q)) ||
          (c.lastText && c.lastText.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => b.lastTime - a.lastTime)
      .slice(0, 100);

    return res.json({ chats: enriched });
  } catch (err) {
    logger.error('[messagePages.getChatsJson]', err);
    return res.status(500).json({ error: 'Gagal memuat daftar percakapan.' });
  }
};

// ─── GET /users/messages/thread?account=<id>&jid=<jid> ───────────────────────
exports.getChatThreadJson = async (req, res) => {
  try {
    const rawAcc = typeof req.query.account === 'string' ? req.query.account.trim() : '';
    const jid = typeof req.query.jid === 'string' ? req.query.jid.trim() : '';
    if (!/^\d+$/.test(rawAcc) || !jid) {
      return res.status(400).json({ error: 'Parameter percakapan tidak valid.' });
    }

    const account = await WhatsAppAccount.findOne({
      where: { id: parseInt(rawAcc, 10), userId: req.user.id },
      attributes: ['id', 'name', 'status', 'allowMedia', 'maxFileSize', 'allowedMimeTypes'],
    });
    if (!account) {
      return res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
    }

    const [msgRows, queueRows, agentSess, contactRow] = await Promise.all([
      Message.findAll({
        where: {
          accountId: account.id,
          [Op.or]: [
            { direction: 'incoming', from: jid },
            { direction: 'outgoing', to: jid },
          ],
        },
        order: [['timestamp', 'DESC']],
        limit: 100,
        raw: true,
      }),
      OutgoingMessage.findAll({
        where: {
          accountId: account.id,
          recipient: jid,
          status: { [Op.in]: ['pending', 'failed'] },
        },
        order: [['createdAt', 'ASC']],
        limit: 40,
        raw: true,
      }),
      AgentSession.findOne({
        where: { whatsappAccountId: account.id, remoteJid: jid },
        attributes: ['pausedUntil'],
        raw: true,
      }),
      Contact.findOne({
        where: { accountId: account.id, jid },
        attributes: ['name', 'phone', 'type'],
        raw: true,
      }),
    ]);

    const labels = await resolveMany([{ jid, accountId: account.id }], req.user.id, (aid) => BaileysService.getSocket(aid));
    const resolved = lookupLabel(labels, account.id, jid);
    const isPaused = Boolean(agentSess?.pausedUntil && new Date(agentSess.pausedUntil) > new Date());

    const msgItems = msgRows.reverse().map((m) => ({
      source: 'message',
      id: m.id,
      messageId: m.messageId,
      direction: m.direction,
      text: m.content || '',
      mediaUrl: m.mediaUrl || null,
      mediaOriginalName: m.mediaOriginalName || null,
      mediaType: m.type || 'text',
      status: m.status || (m.direction === 'incoming' ? 'received' : 'sent'),
      errorMessage: null,
      timestamp: new Date(m.timestamp || m.createdAt).toISOString(),
      senderName: m.senderName || null,
    }));

    const queueItems = queueRows.map((q) => {
      let parsed = {};
      try {
        parsed = typeof q.payload === 'string' ? JSON.parse(q.payload) : (q.payload || {});
      } catch (_) { }
      return {
        source: 'queue',
        id: q.id,
        messageId: null,
        direction: 'outgoing',
        text: parsed.text || parsed.message || '',
        mediaUrl: null,
        mediaOriginalName: parsed.media?.fileName || null,
        mediaType: parsed.media ? (parsed.media.type || 'media') : 'text',
        status: q.status,
        errorMessage: q.errorMessage || null,
        timestamp: new Date(q.createdAt).toISOString(),
        senderName: null,
      };
    });

    const items = [...msgItems, ...queueItems].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    return res.json({
      account: {
        id: account.id,
        name: account.name,
        status: account.status,
        allowMedia: account.allowMedia,
        maxFileSize: account.maxFileSize || DEFAULT_MAX_SIZE_MB,
        allowedMimeTypes: (account.allowedMimeTypes && account.allowedMimeTypes.length > 0)
          ? account.allowedMimeTypes
          : DEFAULT_ALLOWED_MIMETYPES,
      },
      contact: {
        jid,
        label: contactRow?.name || resolved?.label || jid,
        phone: contactRow?.phone || resolved?.phone || null,
        type: contactRow?.type || (jid.endsWith('@g.us') ? 'group' : 'contact'),
        isPaused,
      },
      items,
    });
  } catch (err) {
    logger.error('[messagePages.getChatThreadJson]', err);
    return res.status(500).json({ error: 'Gagal memuat riwayat percakapan.' });
  }
};

// ─── POST /users/messages/send-chat (Kirim pesan cepat dari UI Chat WA Web) ──
exports.sendQuickChatMessage = (req, res) => {
  webMediaUpload(req, res, async (uploadErr) => {
    if (uploadErr) {
      const msg = uploadErr.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran file melebihi batas unggahan sistem.'
        : 'Gagal memproses file lampiran.';
      return res.status(400).json({ error: msg });
    }

    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const rawAccountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
      const rawRecipient = typeof body.recipient === 'string' ? body.recipient.trim() : '';

      if (!/^\d+$/.test(rawAccountId)) {
        return res.status(400).json({ error: 'ID perangkat tidak valid.' });
      }
      const recipient = normalizeRecipientToJid(rawRecipient);
      if (!recipient) {
        return res.status(400).json({ error: 'Nomor atau JID tujuan tidak valid.' });
      }

      const account = await WhatsAppAccount.findOne({
        where: { id: parseInt(rawAccountId, 10), userId: req.user.id },
      });
      if (!account) {
        return res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
      }

      const text = typeof body.text === 'string' ? body.text.trim() : '';
      const file = req.file || null;
      if (!text && !file) {
        return res.status(400).json({ error: 'Isi pesan atau lampiran wajib diisi.' });
      }

      let mediaPayload = null;
      if (file) {
        const validation = await validateUploadedMediaForAccount(account, file);
        if (!validation.ok) {
          return res.status(validation.status || 400).json({ error: validation.error });
        }
        mediaPayload = {
          data: file.buffer.toString('base64'),
          mimetype: validation.actualMimeType,
          fileName: file.originalname || 'attachment',
          type: validation.mediaType,
        };
      }

      const created = await OutgoingMessage.create({
        accountId: account.id,
        recipient,
        payload: { text: text || null, media: mediaPayload },
        status: 'pending',
      });

      return res.status(201).json({
        ok: true,
        item: {
          source: 'queue',
          id: created.id,
          messageId: null,
          direction: 'outgoing',
          text: text || '',
          mediaUrl: null,
          mediaOriginalName: mediaPayload?.fileName || null,
          mediaType: mediaPayload ? (mediaPayload.type || 'media') : 'text',
          status: 'pending',
          errorMessage: null,
          timestamp: new Date(created.createdAt).toISOString(),
        },
      });
    } catch (err) {
      logger.error('[messagePages.sendQuickChatMessage]', err);
      return res.status(500).json({ error: 'Gagal menjadwalkan pesan.' });
    }
  });
};

// ─── POST /users/messages/agent/resume (Human Takeover -> Resume Bot) ────────
exports.resumeAgentSession = async (req, res, next) => {
  const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/users/agents');
  const isJson = expectsJson(req);
  try {
    if (!req.user?.canUseAgent) {
      if (isJson) return res.status(403).json({ ok: false, error: 'Akses AI Agent belum diaktifkan untuk akun Anda.' });
      return res.status(403).send('<h1>403 - Forbidden</h1><p>Akses AI Agent belum diaktifkan untuk akun Anda.</p>');
    }
    const rawAccountId = String(req.body?.accountId || '').trim();
    const remoteJid = String(req.body?.remoteJid || '').trim();
    if (!/^\d+$/.test(rawAccountId) || !remoteJid) {
      if (isJson) return res.status(400).json({ ok: false, error: 'Parameter sesi AI Agent tidak valid.' });
      req.flash('error_msg', 'Parameter sesi AI Agent tidak valid.');
      return res.redirect(redirectTarget);
    }

    const account = await WhatsAppAccount.findOne({
      where: { id: parseInt(rawAccountId, 10), userId: req.user.id },
      attributes: ['id', 'name'],
    });
    if (!account) {
      if (isJson) return res.status(404).json({ ok: false, error: 'Device tidak ditemukan.' });
      req.flash('error_msg', 'Device tidak ditemukan.');
      return res.redirect(redirectTarget);
    }

    await AgentSession.update(
      { pausedUntil: null },
      { where: { whatsappAccountId: account.id, remoteJid } }
    );
    const msg = `Bot AI untuk ${remoteJid} pada "${account.name}" diaktifkan kembali.`;
    if (isJson) return res.json({ ok: true, accountId: account.id, remoteJid, message: msg });
    req.flash('success_msg', msg);
    return res.redirect(redirectTarget);
  } catch (err) {
    logger.error('[messagePages.resumeAgentSession]', err);
    if (isJson) return res.status(500).json({ ok: false, error: 'Gagal mengaktifkan kembali bot AI.' });
    next(err);
  }
};

// ─── POST /users/messages/agent/reset (Reset Memori Sesi AI Agent) ────────────
exports.resetAgentSession = async (req, res, next) => {
  const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/users/agents');
  const isJson = expectsJson(req);
  try {
    if (!req.user?.canUseAgent) {
      if (isJson) return res.status(403).json({ ok: false, error: 'Akses AI Agent belum diaktifkan untuk akun Anda.' });
      return res.status(403).send('<h1>403 - Forbidden</h1><p>Akses AI Agent belum diaktifkan untuk akun Anda.</p>');
    }
    const rawAccountId = String(req.body?.accountId || '').trim();
    const remoteJid = String(req.body?.remoteJid || '').trim();
    if (!/^\d+$/.test(rawAccountId) || !remoteJid) {
      if (isJson) return res.status(400).json({ ok: false, error: 'Parameter sesi AI Agent tidak valid.' });
      req.flash('error_msg', 'Parameter sesi AI Agent tidak valid.');
      return res.redirect(redirectTarget);
    }

    const account = await WhatsAppAccount.findOne({
      where: { id: parseInt(rawAccountId, 10), userId: req.user.id },
      attributes: ['id', 'name'],
    });
    if (!account) {
      if (isJson) return res.status(404).json({ ok: false, error: 'Device tidak ditemukan.' });
      req.flash('error_msg', 'Device tidak ditemukan.');
      return res.redirect(redirectTarget);
    }

    const config = await AgentConfig.findOne({
      where: { whatsappAccountId: account.id },
      attributes: ['sessionMode'],
      raw: true,
    });
    const targets = config?.sessionMode === 'per_account' ? [remoteJid, '__account__'] : [remoteJid];

    await AgentSession.update(
      { acpSessionId: null, pausedUntil: null },
      { where: { whatsappAccountId: account.id, remoteJid: { [Op.in]: targets } } }
    );
    await agentProcessManager.killByAccountId(account.id);

    const msg = `Memori percakapan AI Agent untuk ${remoteJid} telah direset.`;
    if (isJson) return res.json({ ok: true, accountId: account.id, remoteJid, message: msg });
    req.flash('success_msg', msg);
    return res.redirect(redirectTarget);
  } catch (err) {
    logger.error('[messagePages.resetAgentSession]', err);
    if (isJson) return res.status(500).json({ ok: false, error: 'Gagal mereset memori sesi AI Agent.' });
    next(err);
  }
};
