'use strict';

const MAX_BLAST_RECIPIENTS = 200;

const normalizeRecipientToJid = (raw) => {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    if (trimmed.includes('@')) {
        const parts = trimmed.split('@');
        if (parts.length !== 2) return null;
        const [rawUser, server] = parts;
        if (!rawUser || !server) return null;

        if (server === 's.whatsapp.net') {
            const digits = rawUser.split(':')[0];
            if (!/^\d{7,16}$/.test(digits)) return null;
            return `${digits}@s.whatsapp.net`;
        }
        if (server === 'lid') {
            const digits = rawUser.split(':')[0];
            if (!/^\d{5,24}$/.test(digits)) return null;
            return `${digits}@lid`;
        }
        if (server === 'g.us') {
            if (!/^[0-9-]{5,32}$/.test(rawUser)) return null;
            return `${rawUser}@g.us`;
        }
        return null;
    }

    let digits = trimmed.replace(/\D/g, '');
    if (!digits) return null;
    if (digits.startsWith('0')) {
        digits = `62${digits.slice(1)}`;
    } else if (digits.startsWith('8') && digits.length >= 9 && digits.length <= 13) {
        digits = `62${digits}`;
    }

    if (digits.length < 7 || digits.length > 16) return null;
    return `${digits}@s.whatsapp.net`;
};

const parseRecipientsInput = ({ selectedJids = [], rawManualInput = '', max = MAX_BLAST_RECIPIENTS } = {}) => {
    const selectedList = Array.isArray(selectedJids)
        ? selectedJids
        : (typeof selectedJids === 'string' && selectedJids ? [selectedJids] : []);

    const manualTokens = typeof rawManualInput === 'string'
        ? rawManualInput.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean)
        : [];

    const combined = [...selectedList, ...manualTokens];
    const seen = new Set();
    const validJids = [];
    const invalidEntries = [];
    let overflowCount = 0;

    for (const token of combined) {
        const jid = normalizeRecipientToJid(token);
        if (!jid) {
            if (typeof token === 'string' && token.trim()) {
                invalidEntries.push(token.trim());
            }
            continue;
        }
        if (seen.has(jid)) continue;
        seen.add(jid);
        if (validJids.length >= max) {
            overflowCount += 1;
            continue;
        }
        validJids.push(jid);
    }

    return { validJids, invalidEntries, overflowCount };
};

const applyNameTemplate = (template, contactName, fallback = '') => {
    if (typeof template !== 'string') return '';
    const replacement = (contactName && String(contactName).trim())
        ? String(contactName).trim()
        : String(fallback || '').trim();

    if (replacement) {
        return template.replace(/\{nama\}/gi, replacement);
    }

    // Jika nama kosong dan fallback kosong, bersihkan spasi berlebih pada baris terkait tanpa merusak newline.
    return template
        .replace(/[^\S\r\n]*\{nama\}[^\S\r\n]*/gi, (match, offset, full) => {
            const prevChar = offset > 0 ? full[offset - 1] : '';
            const nextChar = offset + match.length < full.length ? full[offset + match.length] : '';
            if (!prevChar || prevChar === '\n' || !nextChar || nextChar === '\n' || /^[,!.?:;]/.test(nextChar)) {
                return '';
            }
            return ' ';
        })
        .trim();
};

module.exports = {
    MAX_BLAST_RECIPIENTS,
    normalizeRecipientToJid,
    parseRecipientsInput,
    applyNameTemplate,
};
