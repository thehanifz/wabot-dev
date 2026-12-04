'use strict';

const path = require('path');
const mime = require('mime-types');

let fileTypePromise = null;
const getFileTypeFromBuffer = async () => {
    if (!fileTypePromise) {
        fileTypePromise = import('file-type')
            .then((mod) => mod.fileTypeFromBuffer)
            .catch(() => null);
    }
    return fileTypePromise;
};

const DEFAULT_MAX_SIZE_MB = parseInt(process.env.UPLOAD_MAX_SIZE_MB, 10) || 15;
const DEFAULT_ALLOWED_MIMETYPES_STRING = process.env.UPLOAD_ALLOWED_MIMETYPES || 'image/jpeg,image/png,application/pdf';
const DEFAULT_ALLOWED_MIMETYPES = DEFAULT_ALLOWED_MIMETYPES_STRING
    .replace(/"/g, '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

const DANGEROUS_MIMETYPES = new Set([
    'text/html',
    'application/xhtml+xml',
    'image/svg+xml',
    'application/javascript',
    'text/javascript',
    'application/x-msdownload',
    'application/x-httpd-php',
]);

const OOXML_MIMES = new Set([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const LEGACY_OFFICE_MIMES = new Set([
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
]);

const TEXT_MIMES = new Set(['text/plain', 'text/csv', 'text/markdown', 'text/x-markdown', 'application/json']);

const normalizeMime = (rawMime) => String(rawMime || '').split(';')[0].trim().toLowerCase();

const isSafeTextBuffer = (buffer, declaredMime) => {
    if (!buffer || buffer.length === 0) return false;
    if (buffer.includes(0x00)) return false;
    const textSample = buffer.slice(0, 8192).toString('utf8');
    if (/<(script|html|svg|iframe|object|embed)\b|<!doctype\s+html/i.test(textSample)) {
        return false;
    }
    if (declaredMime === 'application/json') {
        try {
            JSON.parse(buffer.toString('utf8'));
        } catch (_) {
            return false;
        }
    }
    return true;
};

const detectMimeFromMagicBytes = async (buffer, rawDeclaredMime, originalname = '') => {
    if (!buffer || buffer.length === 0) return null;

    const declaredMime = normalizeMime(rawDeclaredMime);
    const extHintMime = normalizeMime(mime.lookup(path.basename(originalname || '')) || '');

    if (declaredMime && DANGEROUS_MIMETYPES.has(declaredMime)) {
        return declaredMime;
    }

    const fileTypeFromBuffer = await getFileTypeFromBuffer();
    if (buffer.length >= 4 && fileTypeFromBuffer) {
        try {
            const detected = await fileTypeFromBuffer(buffer);
            if (detected?.mime) {
                const detectedMime = normalizeMime(detected.mime);
                if (detectedMime === 'application/zip') {
                    if (OOXML_MIMES.has(declaredMime)) return declaredMime;
                    if (OOXML_MIMES.has(extHintMime)) return extHintMime;
                }
                if (detectedMime === 'application/x-cfb') {
                    if (LEGACY_OFFICE_MIMES.has(declaredMime)) return declaredMime;
                    if (LEGACY_OFFICE_MIMES.has(extHintMime)) return extHintMime;
                }
                if (detectedMime === 'audio/ogg' || detectedMime === 'video/ogg' || detectedMime === 'application/ogg') {
                    if (declaredMime === 'audio/oga' || extHintMime === 'audio/oga') return 'audio/oga';
                    if (declaredMime === 'audio/ogg' || extHintMime === 'audio/ogg') return 'audio/ogg';
                }
                return detectedMime;
            }
        } catch (_) { }
    }

    if (buffer.length >= 4) {
        if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
        if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return 'image/png';
        if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) return 'application/pdf';
        if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return 'image/gif';
        if (buffer[0] === 0x4D && buffer[1] === 0x5A) return 'application/x-msdownload';
        if (buffer.length >= 8 &&
            buffer[0] === 0xD0 && buffer[1] === 0xCF && buffer[2] === 0x11 && buffer[3] === 0xE0 &&
            buffer[4] === 0xA1 && buffer[5] === 0xB1 && buffer[6] === 0x1A && buffer[7] === 0xE1) {
            if (LEGACY_OFFICE_MIMES.has(declaredMime)) return declaredMime;
            if (LEGACY_OFFICE_MIMES.has(extHintMime)) return extHintMime;
            return 'application/x-cfb';
        }
    }

    const effectiveTextMime = TEXT_MIMES.has(declaredMime)
        ? declaredMime
        : (TEXT_MIMES.has(extHintMime) ? extHintMime : '');
    if (effectiveTextMime && isSafeTextBuffer(buffer, effectiveTextMime)) {
        return effectiveTextMime;
    }

    return null;
};

const validateUploadedMediaForAccount = async (account, file) => {
    if (!file || !file.buffer || file.buffer.length === 0) {
        return { ok: false, status: 400, error: 'File yang diunggah kosong atau tidak valid.' };
    }
    if (!account || !account.allowMedia) {
        return { ok: false, status: 403, error: 'Pengiriman media tidak diizinkan untuk sesi ini.' };
    }

    const maxFileSizeMb = (account.maxFileSize !== null && account.maxFileSize > 0) ? account.maxFileSize : DEFAULT_MAX_SIZE_MB;
    const allowedMimeTypes = (Array.isArray(account.allowedMimeTypes) && account.allowedMimeTypes.length > 0)
        ? account.allowedMimeTypes.map(normalizeMime)
        : DEFAULT_ALLOWED_MIMETYPES.map(normalizeMime);

    if (file.size > maxFileSizeMb * 1024 * 1024) {
        return { ok: false, status: 413, error: `Ukuran file melebihi batas maksimal ${maxFileSizeMb} MB.` };
    }

    const actualMimeType = await detectMimeFromMagicBytes(file.buffer, file.mimetype, file.originalname);
    if (!actualMimeType || DANGEROUS_MIMETYPES.has(actualMimeType) || !allowedMimeTypes.includes(actualMimeType)) {
        return {
            ok: false,
            status: 400,
            error: `Tipe file tidak diizinkan: ${actualMimeType || normalizeMime(file.mimetype) || 'unknown'}.`,
        };
    }

    let mediaType = 'document';
    if (actualMimeType.startsWith('image/')) mediaType = 'image';
    else if (actualMimeType.startsWith('video/')) mediaType = 'video';
    else if (actualMimeType.startsWith('audio/')) mediaType = 'audio';

    return {
        ok: true,
        actualMimeType,
        mediaType,
        maxFileSizeMb,
    };
};

module.exports = {
    DEFAULT_MAX_SIZE_MB,
    DEFAULT_ALLOWED_MIMETYPES,
    DANGEROUS_MIMETYPES,
    detectMimeFromMagicBytes,
    validateUploadedMediaForAccount,
};
