'use strict';

const path = require('path');

// Only safe raster image extensions may be rendered inline; SVG, HTML, XML, PDF, etc. force attachment.
const SAFE_INLINE_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

const escapeSqlLike = (str) => String(str).replace(/[\\%_]/g, '\\$&');

const sendSafeMediaFile = (res, filePath, originalFilename) => {
    const ext = path.extname(filePath).toLowerCase();
    const downloadName = path
        .basename(originalFilename || path.basename(filePath))
        .replace(/[\r\n"\\]/g, '_');

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    if (SAFE_INLINE_IMAGE_EXTS.has(ext)) {
        res.setHeader('Content-Disposition', `inline; filename="${downloadName}"`);
    } else {
        res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    }

    return res.sendFile(filePath);
};

module.exports = {
    SAFE_INLINE_IMAGE_EXTS,
    escapeSqlLike,
    sendSafeMediaFile,
};
