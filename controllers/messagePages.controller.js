'use strict';

const multer = require('multer');
const { Op } = require('sequelize');
const { WhatsAppAccount, OutgoingMessage, Contact, sequelize } = require('../models');
const BaileysService = require('../services/baileys.service');
const logger = require('../config/logger');
const { resolveMany, lookupLabel } = require('../services/contact-resolver');
const { escapeSqlLike } = require('../services/media-response.helper');
const { buildDeduplicatedContactWhere } = require('../services/contact.service');
const {
  DEFAULT_MAX_SIZE_MB,
  DEFAULT_ALLOWED_MIMETYPES,
  validateUploadedMediaForAccount,
} = require('../services/media-upload.helper');
const {
  MAX_BLAST_RECIPIENTS,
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

    const recipientLabels = await resolveMany(
      outgoingMessages.map((m) => ({ jid: m.recipient, accountId: m.accountId })),
      req.user.id,
      (accountId) => BaileysService.getSocket(accountId)
    );
    const messageLabels = new Map();
    outgoingMessages.forEach((m) => {
      const resolved = lookupLabel(recipientLabels, m.accountId, m.recipient);
      messageLabels.set(m.id, resolved || { label: m.recipient, title: m.recipient, raw: m.recipient });
    });

    res.render('user-messages', {
      title: 'Messages',
      user: req.user,
      outgoingMessages,
      messageLabels,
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
    req.flash('success_msg', 'Pesan dimasukkan kembali ke antrean.');
    return res.redirect('/users/messages');
  } catch (err) {
    logger.error('[messagePages.retryMessage]', err);
    next(err);
  }
};

// ─── POST /users/messages/:id/cancel ──────────────────────────────────────────
exports.cancelMessage = async (req, res, next) => {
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
    if (msg.status !== 'pending') {
      req.flash('error_msg', 'Hanya pesan berstatus Pending yang dapat dibatalkan.');
      return res.redirect('/users/messages');
    }

    await msg.destroy();
    req.flash('success_msg', 'Antrean pesan dibatalkan.');
    return res.redirect('/users/messages');
  } catch (err) {
    logger.error('[messagePages.cancelMessage]', err);
    next(err);
  }
};
