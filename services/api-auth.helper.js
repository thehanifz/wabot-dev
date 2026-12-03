'use strict';

const crypto = require('crypto');
const { WhatsAppAccount } = require('../models');

const generatePlainApiKey = () => `APIKEY_${crypto.randomBytes(16).toString('hex')}`;

const timingSafeEqualStrings = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Authenticates an API request using single-layer WhatsAppAccount.apiKey getter.
 * Fails closed if sessionId is provided and does not match any account.
 */
const authenticateApiAccount = async (sessionId, apiKey) => {
    if (typeof apiKey !== 'string' || !apiKey) {
        return { account: null, status: 401, error: 'Akses ditolak. API Key diperlukan.' };
    }

    if (sessionId !== undefined && sessionId !== null && sessionId !== '') {
        if (typeof sessionId !== 'string') {
            return { account: null, status: 401, error: 'Akses ditolak. Session ID tidak valid.' };
        }
        const account = await WhatsAppAccount.findOne({ where: { sessionId } });
        if (!account || !account.apiKey) {
            return { account: null, status: 401, error: 'Akses ditolak.' };
        }
        if (!timingSafeEqualStrings(account.apiKey, apiKey)) {
            return { account: null, status: 401, error: 'Akses ditolak.' };
        }
        return { account, status: 200, error: null };
    }

    // Fallback scan only when sessionId is intentionally omitted (e.g., /api/media/temp/:filename)
    const allAccounts = await WhatsAppAccount.findAll({ attributes: ['id', 'apiKey', 'sessionId'] });
    for (const acc of allAccounts) {
        if (acc.apiKey && timingSafeEqualStrings(acc.apiKey, apiKey)) {
            return { account: acc, status: 200, error: null };
        }
    }

    return { account: null, status: 401, error: 'Akses ditolak. API Key tidak valid.' };
};

module.exports = {
    generatePlainApiKey,
    timingSafeEqualStrings,
    authenticateApiAccount,
};
