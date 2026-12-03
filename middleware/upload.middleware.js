const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const mime = require('mime-types');
const logger = require('../config/logger');
const { authenticateApiAccount } = require('../services/api-auth.helper');
const {
    DEFAULT_MAX_SIZE_MB,
    validateUploadedMediaForAccount,
} = require('../services/media-upload.helper');

const PRIVATE_UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const MAX_RAW_UPLOAD_BYTES = Math.max(DEFAULT_MAX_SIZE_MB, 20) * 1024 * 1024;

const memoryUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_RAW_UPLOAD_BYTES,
        files: 1,
    },
}).any();

const handleMediaUpload = (req, res, next) => {
    memoryUpload(req, res, async (err) => {
        if (err) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(413).json({ error: 'Ukuran file melebihi batas yang diizinkan.' });
            }
            if (err.code === 'LIMIT_FILE_COUNT') {
                return res.status(400).json({ error: 'Hanya 1 file yang diizinkan per permintaan.' });
            }
            return res.status(400).json({ error: 'Gagal memproses upload.' });
        }

        try {
            const headers = Object.keys(req.headers).reduce((destination, key) => {
                destination[key.toLowerCase()] = req.headers[key];
                return destination;
            }, {});

            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const apiKeyFromRequest = body.apiKey || headers['x-api-key'];
            const sessionIdFromRequest = body.sessionId || body.sessionid;

            if (!apiKeyFromRequest || !sessionIdFromRequest) {
                return res.status(401).json({ error: 'Akses ditolak. API Key atau Session ID tidak ditemukan.' });
            }

            const auth = await authenticateApiAccount(sessionIdFromRequest, apiKeyFromRequest);
            if (!auth.account) {
                return res.status(auth.status).json({ error: auth.error });
            }
            const account = auth.account;

            const file = req.files && req.files.length > 0 ? req.files[0] : null;

            if (file) {
                const validation = await validateUploadedMediaForAccount(account, file);
                if (!validation.ok) {
                    return res.status(validation.status).json({ error: validation.error });
                }

                fs.mkdirSync(PRIVATE_UPLOAD_DIR, { recursive: true });

                const safeExt = mime.extension(validation.actualMimeType) || 'bin';
                const randomName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${safeExt}`;
                const filePath = path.join(PRIVATE_UPLOAD_DIR, randomName);

                fs.writeFileSync(filePath, file.buffer);

                req.file = {
                    ...file,
                    path: filePath,
                    mimetype: validation.actualMimeType,
                    url: `/dashboard/uploads/${randomName}`,
                };
            }

            req.account = account;
            req.accountId = account.id;

            next();

        } catch (error) {
            logger.error('Error saat menangani unggahan media:', error);
            return res.status(500).json({ error: 'Kesalahan internal pada server.' });
        }
    });
};

module.exports = {
    handleMediaUpload,
    MAX_RAW_UPLOAD_BYTES,
};
