const logger = require('../config/logger');
const { authenticateApiAccount } = require('../services/api-auth.helper');

const validateApiKey = async (req, res, next) => {
    try {
        const headers = Object.keys(req.headers).reduce((destination, key) => {
            destination[key.toLowerCase()] = req.headers[key];
            return destination;
        }, {});

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const apiKeyFromRequest = body.apiKey || headers['x-api-key'];
        const sessionIdFromRequest = body.sessionId || body.sessionid || req.query.sessionId || req.query.sessionid;

        if (!apiKeyFromRequest || !sessionIdFromRequest) {
            return res.status(401).json({ error: 'Akses ditolak. API Key atau Session ID tidak ditemukan.' });
        }

        const auth = await authenticateApiAccount(sessionIdFromRequest, apiKeyFromRequest);
        if (!auth.account) {
            return res.status(auth.status).json({ error: auth.error });
        }

        req.account = auth.account;
        req.accountId = auth.account.id;

        next();

    } catch (error) {
        logger.error('Error di middleware validasi API Key:', error);
        res.status(500).json({ error: 'Kesalahan internal pada server.' });
    }
};

module.exports = {
    validateApiKey,
};
