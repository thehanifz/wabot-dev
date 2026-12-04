const { WhatsAppAccount, AgentConfig, AgentSession, sequelize } = require('../models');
const multer = require('multer');
const path = require('path');
const logger = require('../config/logger');
const BaileysService = require('../services/baileys.service');
const { generateSessionId } = require('../services/session-id.service');
const { generatePlainApiKey } = require('../services/api-auth.helper');
const { validateWebhookUrl, getSafeRedirectTarget } = require('../services/url-validator.service');
const { emitToAdmins } = require('../services/socket.service');
const { getSetting } = require('../services/setting.service');

const expectsJson = (req) => Boolean(
    req.xhr || (req.headers?.accept && String(req.headers.accept).includes('application/json'))
);
const { detectMimeFromMagicBytes, DANGEROUS_MIMETYPES } = require('../services/media-upload.helper');
const {
    KNOWLEDGE_ALLOWED_EXTS,
    ensureWorkspace,
    listKnowledgeFiles,
    saveKnowledgeFile,
    deleteKnowledgeFile,
} = require('../services/agent/workspace.service');
const agentProcessManager = require('../services/agent/agent-process.manager');
const mimeTypeList = require('../config/mimetype');

const ALLOWED_AGENT_TOOLS_WHITELIST = new Set([
    'read_file',
    'list_dir',
    'grep_search',
    'find_by_name',
    'sheets_list_tabs',
    'sheets_read',
    'sheets_append',
]);

const knowledgeUploadMiddleware = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
}).single('knowledgeFile');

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
    const isJson = expectsJson(req);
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
            const msg = `Pengaturan untuk akun "${account.name}" berhasil disimpan.`;
            if (isJson) return res.json({ ok: true, accountId: account.id, message: msg });
            req.flash('success_msg', msg);
        } else {
            if (isJson) return res.status(404).json({ ok: false, error: 'Akun tidak ditemukan.' });
            req.flash('error_msg', 'Akun tidak ditemukan.');
        }
    } catch (error) {
        logger.error(`Gagal menyimpan pengaturan untuk akun ${accountId}:`, error);
        const errMsg = error.statusCode === 400 ? error.message : 'Terjadi kesalahan saat menyimpan pengaturan.';
        if (isJson) return res.status(error.statusCode === 400 ? 400 : 500).json({ ok: false, error: errMsg });
        req.flash('error_msg', errMsg);
    }
    res.redirect(redirectTarget);
};

const connectAccount = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    const isJson = expectsJson(req);
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            if (isJson) return res.status(404).json({ ok: false, error: 'Akun tidak ditemukan.' });
            req.flash('error_msg', 'Akun tidak ditemukan.');
            return res.redirect(redirectTarget);
        }

        await BaileysService.connect(accountId, false, true);
        const msg = 'Proses koneksi WhatsApp dimulai.';
        if (isJson) return res.json({ ok: true, accountId, status: 'connecting', message: msg });
        req.flash('success_msg', msg);
    } catch (error) {
        logger.error('Gagal memulai koneksi akun:', error);
        const errMsg = error.statusCode === 400 ? error.message : 'Gagal memulai koneksi.';
        if (isJson) return res.status(error.statusCode === 400 ? 400 : 500).json({ ok: false, error: errMsg });
        req.flash('error_msg', errMsg);
    }
    res.redirect(redirectTarget);
};

const disconnectAccount = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    const isJson = expectsJson(req);
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            if (isJson) return res.status(404).json({ ok: false, error: 'Akun tidak ditemukan.' });
            req.flash('error_msg', 'Akun tidak ditemukan.');
            return res.redirect(redirectTarget);
        }

        await BaileysService.disconnect(accountId);
        const msg = 'Koneksi akun berhasil diputuskan.';
        if (isJson) return res.json({ ok: true, accountId, status: 'disconnected', message: msg });
        req.flash('success_msg', msg);
    } catch (error) {
        logger.error('Gagal memutuskan koneksi akun:', error);
        const errMsg = error.statusCode === 400 ? error.message : 'Gagal memutuskan koneksi.';
        if (isJson) return res.status(error.statusCode === 400 ? 400 : 500).json({ ok: false, error: errMsg });
        req.flash('error_msg', errMsg);
    }
    res.redirect(redirectTarget);
};

const deleteAccount = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/dashboard');
    const isJson = expectsJson(req);
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (account) {
            await BaileysService.disconnect(accountId);
            await account.destroy();
            emitToAdmins('admin-device-deleted', { accountId });
            const msg = 'Sesi berhasil dihapus.';
            if (isJson) return res.json({ ok: true, accountId, message: msg });
            req.flash('success_msg', msg);
        } else {
            if (isJson) return res.status(404).json({ ok: false, error: 'Sesi tidak ditemukan.' });
            req.flash('error_msg', 'Sesi tidak ditemukan.');
        }
    } catch (error) {
        logger.error(`Gagal menghapus sesi ${req.params.accountId}:`, error);
        const errMsg = error.statusCode === 400 ? error.message : 'Terjadi kesalahan saat menghapus sesi.';
        if (isJson) return res.status(error.statusCode === 400 ? 400 : 500).json({ ok: false, error: errMsg });
        req.flash('error_msg', errMsg);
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

// ─── AI Agent Config & Knowledge Base (v4.2.0) ───────────────────────────────

const ensureAgentAuthorized = (req, res) => {
    if (!req.user?.canUseAgent) {
        res.status(403).json({ error: 'Akses AI Agent belum diaktifkan untuk akun Anda. Hubungi Admin.' });
        return false;
    }
    if (getSetting('agent_global_enabled', true) === false) {
        res.status(403).json({ error: 'Layanan AI Agent sedang dinonaktifkan secara global oleh Admin.' });
        return false;
    }
    return true;
};

const getAgentConfig = async (req, res) => {
    try {
        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            return res.status(404).json({ error: 'Device tidak ditemukan.' });
        }

        const globalEnabled = getSetting('agent_global_enabled', true) !== false;
        const canUseAgent = Boolean(req.user?.canUseAgent);
        const config = await AgentConfig.findOne({ where: { whatsappAccountId: account.id } });
        const mcp = canUseAgent && config ? config.getDecryptedMcpConfig() : null;
        const knowledgeFiles = canUseAgent ? listKnowledgeFiles(req.user.id, account.id) : [];

        return res.json({
            canUseAgent,
            globalEnabled,
            dailyLimit: req.user?.agentDailyLimit ?? 100,
            dailyUsed: req.user?.agentDailyUsed ?? 0,
            allowedProviders: Array.isArray(req.user?.allowedAgentProviders)
                ? req.user.allowedAgentProviders
                : ['internal_acp'],
            config: config
                ? {
                    isEnabled: config.isEnabled,
                    providerType: config.providerType,
                    sessionMode: config.sessionMode,
                    replyScope: config.replyScope,
                    routingMode: config.routingMode || 'ai_only',
                    systemPrompt: config.systemPrompt || '',
                    humanTakeoverMinutes: config.humanTakeoverMinutes,
                    allowedTools: Array.isArray(config.allowedTools) ? config.allowedTools : ['read_file', 'list_dir'],
                    hasMcpConfig: Boolean(mcp?.spreadsheetId && mcp?.serviceAccountJson),
                    spreadsheetId: mcp?.spreadsheetId || '',
                }
                : {
                    isEnabled: false,
                    providerType: 'internal_acp',
                    sessionMode: 'per_contact',
                    replyScope: 'private_only',
                    routingMode: 'ai_only',
                    systemPrompt: '',
                    humanTakeoverMinutes: 30,
                    allowedTools: ['read_file', 'list_dir'],
                    hasMcpConfig: false,
                    spreadsheetId: '',
                },
            knowledgeFiles,
        });
    } catch (error) {
        logger.error('[account.getAgentConfig]', error);
        const statusCode = error.statusCode || 500;
        return res.status(statusCode).json({ error: statusCode === 400 ? error.message : 'Gagal memuat konfigurasi AI Agent.' });
    }
};

const updateAgentConfig = async (req, res) => {
    try {
        if (!ensureAgentAuthorized(req, res)) return;

        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            return res.status(404).json({ error: 'Device tidak ditemukan.' });
        }

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const isEnabled = body.isEnabled === true || body.isEnabled === 'true' || body.isEnabled === 'on';
        const allowedProviders = Array.isArray(req.user.allowedAgentProviders)
            ? req.user.allowedAgentProviders
            : ['internal_acp'];
        const providerType = typeof body.providerType === 'string' && allowedProviders.includes(body.providerType)
            ? body.providerType
            : 'internal_acp';

        const sessionMode = ['per_contact', 'per_account'].includes(body.sessionMode)
            ? body.sessionMode
            : 'per_contact';
        const replyScope = ['private_only', 'group_mention', 'all'].includes(body.replyScope)
            ? body.replyScope
            : 'private_only';
        const validRoutingModes = ['ai_only', 'webhook_only', 'ai_fallback_webhook', 'webhook_fallback_ai', 'parallel'];
        const routingMode = validRoutingModes.includes(body.routingMode) ? body.routingMode : 'ai_only';

        const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt.trim().slice(0, 8000) : '';
        const rawTakeover = parseInt(String(body.humanTakeoverMinutes ?? '30'), 10);
        const humanTakeoverMinutes = Number.isFinite(rawTakeover) ? Math.min(Math.max(rawTakeover, 1), 1440) : 30;

        let allowedTools = ['read_file', 'list_dir'];
        if (Array.isArray(body.allowedTools)) {
            const filtered = body.allowedTools
                .map((t) => String(t).trim())
                .filter((t) => ALLOWED_AGENT_TOOLS_WHITELIST.has(t));
            if (filtered.length > 0) allowedTools = [...new Set(filtered)];
        }

        let [config] = await AgentConfig.findOrCreate({
            where: { whatsappAccountId: account.id },
            defaults: { whatsappAccountId: account.id },
        });

        config.isEnabled = isEnabled;
        config.providerType = providerType;
        config.sessionMode = sessionMode;
        config.replyScope = replyScope;
        config.routingMode = routingMode;
        config.systemPrompt = systemPrompt || null;
        config.humanTakeoverMinutes = humanTakeoverMinutes;
        config.allowedTools = allowedTools;

        const spreadsheetId = typeof body.spreadsheetId === 'string' ? body.spreadsheetId.trim() : '';
        const serviceAccountRaw = typeof body.serviceAccountJson === 'string' ? body.serviceAccountJson.trim() : '';

        if (body.clearMcpConfig === true || body.clearMcpConfig === 'true') {
            config.setMcpConfig(null);
        } else if (spreadsheetId || serviceAccountRaw) {
            const existingMcp = config.getDecryptedMcpConfig() || {};
            const nextSpreadsheetId = spreadsheetId || existingMcp.spreadsheetId || '';
            let nextCreds = existingMcp.serviceAccountJson || '';

            if (serviceAccountRaw) {
                let parsedCreds;
                try {
                    parsedCreds = JSON.parse(serviceAccountRaw);
                } catch (_) {
                    return res.status(400).json({ error: 'Format Service Account JSON tidak valid.' });
                }
                if (!parsedCreds?.client_email || !parsedCreds?.private_key) {
                    return res.status(400).json({ error: 'Service Account JSON wajib memuat client_email dan private_key.' });
                }
                if (parsedCreds.token_uri) {
                    validateWebhookUrl(parsedCreds.token_uri);
                }
                nextCreds = serviceAccountRaw;
            }

            if (nextSpreadsheetId && !/^[a-zA-Z0-9_-]{10,120}$/.test(nextSpreadsheetId)) {
                return res.status(400).json({ error: 'Format Google Spreadsheet ID tidak valid.' });
            }

            if (nextSpreadsheetId && nextCreds) {
                config.setMcpConfig({ spreadsheetId: nextSpreadsheetId, serviceAccountJson: nextCreds });
            } else if (!nextCreds) {
                return res.status(400).json({ error: 'Isi Service Account JSON untuk mengaktifkan konektor Google Sheets.' });
            }
        }

        await config.save();
        ensureWorkspace(req.user.id, account.id, systemPrompt);

        // Restart proses aktif agar MCP / prompt / toggle terbaru langsung diterapkan
        await agentProcessManager.killByAccountId(account.id);

        return res.json({
            ok: true,
            message: 'Pengaturan AI Agent berhasil disimpan.',
            hasMcpConfig: Boolean(config.getDecryptedMcpConfig()?.spreadsheetId),
        });
    } catch (error) {
        logger.error('[account.updateAgentConfig]', error);
        const statusCode = error.statusCode || 500;
        return res.status(statusCode).json({ error: error.message || 'Gagal menyimpan pengaturan AI Agent.' });
    }
};

const uploadKnowledge = (req, res) => {
    if (!ensureAgentAuthorized(req, res)) return;

    knowledgeUploadMiddleware(req, res, async (uploadErr) => {
        if (uploadErr) {
            const msg = uploadErr.code === 'LIMIT_FILE_SIZE'
                ? 'Ukuran file knowledge base maksimal 10 MB.'
                : 'Gagal mengunggah file knowledge base.';
            return res.status(400).json({ error: msg });
        }

        try {
            const accountId = parseAccountId(req.params.accountId);
            const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
            if (!account) {
                return res.status(404).json({ error: 'Device tidak ditemukan.' });
            }

            const file = req.file;
            if (!file || !file.buffer) {
                return res.status(400).json({ error: 'Pilih file .txt, .md, .pdf, atau .csv.' });
            }

            const ext = path.extname(file.originalname || '').toLowerCase();
            if (!KNOWLEDGE_ALLOWED_EXTS.has(ext)) {
                return res.status(400).json({ error: 'Ekstensi knowledge base hanya mendukung .txt, .md, .pdf, atau .csv.' });
            }

            const detected = await detectMimeFromMagicBytes(file.buffer, file.mimetype, file.originalname);
            const allowedKnowledgeMimes = new Set(['application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'text/x-markdown', 'application/octet-stream']);
            if (!detected || DANGEROUS_MIMETYPES.has(detected) || (ext === '.pdf' && detected !== 'application/pdf') || !allowedKnowledgeMimes.has(detected)) {
                return res.status(400).json({ error: 'Isi file tidak valid atau bertipe terlarang.' });
            }

            const savedName = saveKnowledgeFile(req.user.id, account.id, file.originalname, file.buffer);
            return res.json({
                ok: true,
                fileName: savedName,
                files: listKnowledgeFiles(req.user.id, account.id),
            });
        } catch (error) {
            logger.error('[account.uploadKnowledge]', error);
            return res.status(400).json({ error: error.message || 'Gagal menyimpan file knowledge base.' });
        }
    });
};

const removeKnowledge = async (req, res) => {
    try {
        if (!ensureAgentAuthorized(req, res)) return;

        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            return res.status(404).json({ error: 'Device tidak ditemukan.' });
        }

        const deleted = deleteKnowledgeFile(req.user.id, account.id, req.params.filename);
        return res.json({
            ok: deleted,
            files: listKnowledgeFiles(req.user.id, account.id),
        });
    } catch (error) {
        logger.error('[account.removeKnowledge]', error);
        return res.status(400).json({ error: error.message || 'Gagal menghapus file knowledge base.' });
    }
};

const resetAllAgentSessions = async (req, res) => {
    try {
        if (!ensureAgentAuthorized(req, res)) return;

        const accountId = parseAccountId(req.params.accountId);
        const account = await WhatsAppAccount.findOne({ where: { id: accountId, userId: req.user.id } });
        if (!account) {
            return res.status(404).json({ error: 'Device tidak ditemukan.' });
        }

        await AgentSession.update(
            { acpSessionId: null, pausedUntil: null },
            { where: { whatsappAccountId: account.id } }
        );
        await agentProcessManager.killByAccountId(account.id);

        return res.json({ ok: true, message: 'Semua memori & status jeda AI Agent pada device ini direset.' });
    } catch (error) {
        logger.error('[account.resetAllAgentSessions]', error);
        return res.status(500).json({ error: 'Gagal mereset sesi AI Agent.' });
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
    getAgentConfig,
    updateAgentConfig,
    uploadKnowledge,
    removeKnowledge,
    resetAllAgentSessions,
};
