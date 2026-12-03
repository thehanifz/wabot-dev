const { WhatsAppAccount, sequelize } = require('../models');
const logger = require('../config/logger');
const BaileysService = require('../services/baileys.service');
const { generateSessionId } = require('../services/session-id.service');
const { generatePlainApiKey } = require('../services/api-auth.helper');
const { validateWebhookUrl, getSafeRedirectTarget } = require('../services/url-validator.service');
const mimeTypeList = require('../config/mimetype');

const ALLOWED_MIME_SET = new Set(mimeTypeList.map(item => item.value));

const parseAccountId = (rawAccountId) => {
    if (!/^\d+$/.test(String(rawAccountId))) {
        const error = new Error('accountId tidak valid.');
        error.statusCode = 400;
        throw error;
    }

    return parseInt(rawAccountId, 10);
};

// H-03 / C-03 FIX: Validate API key format and strength before saving
const API_KEY_PATTERN = /^APIKEY_[A-Fa-f0-9]{32}$/;

const normalizeAndValidateApiKey = (rawApiKey) => {
    if (typeof rawApiKey !== 'string') {
        const error = new Error('API key tidak valid.');
        error.statusCode = 400;
        throw error;
    }

    const trimmed = rawApiKey.trim();
    if (!API_KEY_PATTERN.test(trimmed)) {
        const error = new Error('Format API key tidak valid. Gunakan API key hasil generate sistem (APIKEY_ diikuti 32 karakter hex).');
        error.statusCode = 400;
        throw error;
    }

    return trimmed;
};

const safeHostname = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
        return new URL(rawUrl).hostname;
    } catch (_) {
        return null;
    }
};

const addAccount = async (req, res) => {
    const { name } = req.body || {};
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    try {
        // REQ-25: Validate and sanitize account name input
        if (!name || typeof name !== 'string') {
            req.flash('error_msg', 'Nama akun diperlukan.');
            return res.redirect(redirectTarget);
        }

        // Remove dangerous characters and strip HTML-like tags
        const safeName = name
            .trim()
            .replace(/[<>"'&]/g, '')
            .slice(0, 100);

        if (safeName.length < 1) {
            req.flash('error_msg', 'Nama akun tidak valid.');
            return res.redirect(redirectTarget);
        }

        const currentUser = req.user;
        const sessionLimit = currentUser.sessionLimit ?? 1;

        const created = await sequelize.transaction(async (t) => {
            const currentAccountCount = await WhatsAppAccount.count({
                where: { userId: currentUser.id },
                transaction: t,
            });

            if (currentAccountCount >= sessionLimit) {
                return false;
            }

            const newSessionId = await generateSessionId();
            const plainApiKey = generatePlainApiKey();

            await WhatsAppAccount.create({
                name: safeName,
                sessionId: newSessionId,
                userId: req.user.id,
                status: 'disconnected',
                apiKey: plainApiKey, // Model setter handles single-layer encryption
            }, { transaction: t });

            return true;
        });

        if (!created) {
            req.flash('error_msg', `Anda telah mencapai batas maksimum sesi (${sessionLimit} sesi).`);
            return res.redirect(redirectTarget);
        }

        req.flash('success_msg', 'Akun berhasil ditambahkan.');
    } catch (error) {
        logger.error('Gagal menambahkan akun:', error);
        req.flash('error_msg', 'Gagal menambahkan akun.');
    }
    res.redirect(redirectTarget);
};

const getSettings = async (req, res) => {
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });

        if (!account) {
            return res.status(404).json({ error: 'Akun tidak ditemukan.' });
        }

        return res.json({
            webhookUrl: account.webhookUrl,
            apiKey: account.apiKey, // Model getter already decrypts once
            maxFileSize: account.maxFileSize,
            allowedMimeTypes: account.allowedMimeTypes || [],
            allowMedia: account.allowMedia,
        });
    } catch (error) {
        logger.error('Gagal mengambil detail pengaturan akun:', error);
        const statusCode = error.statusCode || 500;
        return res.status(statusCode).json({
            error: statusCode === 400 ? error.message : 'Gagal mengambil pengaturan akun.'
        });
    }
};

const updateSettings = async (req, res) => {
    let accountId = req.params.accountId;
    const { webhookUrl, apiKey, maxFileSize, allowedMimeTypes } = req.body || {};
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    try {
        accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (account) {
            const oldWebhookUrl = account.webhookUrl;

            let parsedMaxFileSize = null;
            if (maxFileSize !== undefined && maxFileSize !== null && String(maxFileSize).trim() !== '') {
                const rawSize = String(maxFileSize).trim();
                if (!/^\d+$/.test(rawSize)) {
                    const sizeErr = new Error('Ukuran file maksimal harus berupa angka bulat (1–50 MB).');
                    sizeErr.statusCode = 400;
                    throw sizeErr;
                }
                parsedMaxFileSize = parseInt(rawSize, 10);
                if (parsedMaxFileSize < 1 || parsedMaxFileSize > 50) {
                    const rangeErr = new Error('Ukuran file maksimal harus antara 1 hingga 50 MB.');
                    rangeErr.statusCode = 400;
                    throw rangeErr;
                }
            }

            let parsedAllowedMimeTypes = null;
            if (allowedMimeTypes) {
                let typesArray = [];
                if (Array.isArray(allowedMimeTypes)) {
                    typesArray = allowedMimeTypes.filter(t => typeof t === 'string').map(t => t.trim()).filter(Boolean);
                } else if (typeof allowedMimeTypes === 'string') {
                    typesArray = allowedMimeTypes.split(',').map(type => type.trim()).filter(Boolean);
                }

                const filteredTypes = typesArray.filter(type => ALLOWED_MIME_SET.has(type));
                if (typesArray.length > 0 && filteredTypes.length !== typesArray.length) {
                    const mimeErr = new Error('Terdapat tipe MIME yang tidak diizinkan.');
                    mimeErr.statusCode = 400;
                    throw mimeErr;
                }

                if (filteredTypes.length > 0) {
                    parsedAllowedMimeTypes = filteredTypes;
                }
            }

            const newWebhookUrl = validateWebhookUrl(webhookUrl);

            if (oldWebhookUrl !== newWebhookUrl) {
                logger.info('[AUDIT] webhookUrl changed', {
                    userId: req.user.id,
                    userEmail: req.user.email,
                    accountId: account.id,
                    sessionId: account.sessionId,
                    oldDomain: safeHostname(oldWebhookUrl),
                    newDomain: safeHostname(newWebhookUrl),
                    ip: req.ip,
                    timestamp: new Date().toISOString(),
                });
            }

            const nextApiKey = apiKey
                ? normalizeAndValidateApiKey(apiKey)
                : account.apiKey;

            await account.update({
                webhookUrl: newWebhookUrl,
                apiKey: nextApiKey,
                maxFileSize: parsedMaxFileSize,
                allowedMimeTypes: parsedAllowedMimeTypes
            });
            req.flash('success_msg', `Pengaturan untuk akun "${account.name}" berhasil disimpan.`);
        } else {
            req.flash('error_msg', 'Akun tidak ditemukan.');
        }
    } catch (error) {
        logger.error(`Gagal menyimpan pengaturan untuk akun ${accountId}:`, error);
        req.flash('error_msg', error.statusCode === 400 ? error.message : 'Terjadi kesalahan saat menyimpan pengaturan.');
    }
    res.redirect(redirectTarget);
};

const connectAccount = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            req.flash('error_msg', 'Akun tidak ditemukan.');
            return res.redirect(redirectTarget);
        }

        await BaileysService.connect(accountId, false, true);
        req.flash('success_msg', 'Proses koneksi WhatsApp dimulai.');
    } catch (error) {
        logger.error('Gagal memulai koneksi akun:', error);
        req.flash('error_msg', error.statusCode === 400 ? error.message : 'Gagal memulai koneksi.');
    }
    res.redirect(redirectTarget);
};

const disconnectAccount = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            req.flash('error_msg', 'Akun tidak ditemukan.');
            return res.redirect(redirectTarget);
        }

        await BaileysService.disconnect(accountId);
        req.flash('success_msg', 'Koneksi akun berhasil diputuskan.');
    } catch (error) {
        logger.error('Gagal memutuskan koneksi akun:', error);
        req.flash('error_msg', error.statusCode === 400 ? error.message : 'Gagal memutuskan koneksi.');
    }
    res.redirect(redirectTarget);
};

const deleteAccount = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (account) {
            await BaileysService.disconnect(accountId);
            await account.destroy();
            req.flash('success_msg', 'Sesi berhasil dihapus.');
        } else {
            req.flash('error_msg', 'Sesi tidak ditemukan.');
        }
    } catch (error) {
        logger.error(`Gagal menghapus sesi ${req.params.accountId}:`, error);
        req.flash('error_msg', error.statusCode === 400 ? error.message : 'Terjadi kesalahan saat menghapus sesi.');
    }
    res.redirect(redirectTarget);
};

const generateApiKey = (req, res) => {
    try {
        const newApiKey = generatePlainApiKey();
        res.json({ apiKey: newApiKey });
    } catch (error) {
        logger.error('Gagal generate API key:', error);
        res.status(500).json({ error: 'Gagal generate API key' });
    }
};

module.exports = {
    addAccount,
    getSettings,
    updateSettings,
    connectAccount,
    disconnectAccount,
    deleteAccount,
    generateApiKey,
};
