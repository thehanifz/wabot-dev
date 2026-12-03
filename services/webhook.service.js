const axios = require('axios');
const https = require('https');
const { WhatsAppAccount } = require('../models');
const logger = require('../config/logger');
const crypto = require('crypto');
const { validateWebhookUrl, resolveAndAssertPublicHost } = require('./url-validator.service');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sanitizeWebhookData = (data) => {
    if (!data || typeof data !== 'object') {
        return data;
    }

    const sanitized = { ...data };
    delete sanitized.accountId;
    return sanitized;
};

const createPinnedHttpsAgent = (pinnedRecord) => new https.Agent({
    lookup: (_hostname, options, callback) => {
        if (options && options.all) {
            return callback(null, [{ address: pinnedRecord.address, family: pinnedRecord.family }]);
        }
        return callback(null, pinnedRecord.address, pinnedRecord.family);
    }
});

const signWebhookPayload = (bodyString, signingKey) => {
    if (!signingKey || typeof signingKey !== 'string') return null;
    const signature = crypto
        .createHmac('sha256', signingKey)
        .update(bodyString)
        .digest('hex');
    return `sha256=${signature}`;
};

const sendWebhook = async (type, data) => {
    try {
        const sessionId = data?.sessionId;
        if (!sessionId) {
            logger.warn('Webhook diabaikan karena sessionId tidak tersedia.');
            return false;
        }

        const account = await WhatsAppAccount.findOne({ where: { sessionId } });
        if (!account || !account.webhookUrl) {
            return false;
        }

        let validatedUrl;
        let pinnedRecord;
        try {
            validatedUrl = validateWebhookUrl(account.webhookUrl);
            if (!validatedUrl) return false;
            const parsedUrl = new URL(validatedUrl);
            pinnedRecord = await resolveAndAssertPublicHost(parsedUrl.hostname);
        } catch (ssrfError) {
            logger.warn(`[SSRF-BLOCK] Webhook ditolak: ${ssrfError.message}`);
            return false;
        }

        const payload = {
            sessionId,
            type,
            timestamp: new Date(),
            data: sanitizeWebhookData(data),
        };

        const bodyString = JSON.stringify(payload);
        const headers = { 'Content-Type': 'application/json' };
        const signingKey = account.apiKey || process.env.WEBHOOK_SECRET;
        const signatureHeader = signWebhookPayload(bodyString, signingKey);
        if (signatureHeader) {
            headers['X-WA-Signature'] = signatureHeader;
        }

        const httpsAgent = createPinnedHttpsAgent(pinnedRecord);
        let lastError = null;
        const maxAttempts = 2;

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            try {
                await axios.post(validatedUrl, bodyString, {
                    timeout: 5000,
                    maxContentLength: 102400,
                    maxBodyLength: 512000,
                    headers,
                    maxRedirects: 0,
                    httpsAgent,
                });
                return true;
            } catch (error) {
                lastError = error;
                if (attempt < maxAttempts) {
                    await sleep(attempt * 1000);
                }
            }
        }

        throw lastError;
    } catch (error) {
        logger.error(`❌ Gagal kirim webhook: ${error.message}`);
        return false;
    }
};

module.exports = { sendWebhook, signWebhookPayload };
