const { Op } = require('sequelize');
const { WhatsAppAccount, OutgoingMessage } = require('../models');
const BaileysService = require('./baileys.service');
const { emitToUser } = require('./socket.service');
const logger = require('../config/logger');

const MIN_DELAY = 300;  // 0.3 detik
const MAX_DELAY = 2000; // 2 detik
let isJobRunning = false;
const nextAllowedSendAt = new Map(); // accountId -> timestamp ms (untuk jeda opsional blast)

const notifyOutgoingStatus = (userId, message, waMessageId = null) => {
    if (!userId || !message) return;
    emitToUser(userId, 'outgoing-message-status', {
        id: message.id,
        accountId: message.accountId,
        recipient: message.recipient,
        status: message.status,
        errorMessage: message.errorMessage || null,
        waMessageId: waMessageId || null,
    });
};

// Fungsi "pekerja" cerdas dengan logika Round-Robin (tidak berubah)
const processQueue = async () => {
    if (isJobRunning) {
        return;
    }
    isJobRunning = true;

    try {
        const activeAccounts = await WhatsAppAccount.findAll({
            where: { status: 'connected' },
            attributes: ['id', 'userId'],
            raw: true,
        });

        if (activeAccounts.length === 0) {
            return;
        }

        for (const account of activeAccounts) {
            const { id: accountId, userId } = account;
            // Lewati akun yang socket-nya sedang putus/reconnect sementara agar pesan tetap 'pending'
            if (!BaileysService.isSocketOpen(accountId)) {
                continue;
            }

            const allowedAt = nextAllowedSendAt.get(accountId) || 0;
            if (Date.now() < allowedAt) {
                continue;
            }

            const messageToSend = await OutgoingMessage.findOne({
                where: {
                    accountId: accountId,
                    status: 'pending',
                },
                order: [['createdAt', 'ASC']],
            });

            if (messageToSend) {
                let customDelayMs = 0;
                try {
                    const { recipient, payload } = messageToSend;
                    if (!payload || typeof payload !== 'object') {
                        await messageToSend.update({
                            status: 'failed',
                            errorMessage: 'Payload pesan tidak valid atau korup.',
                        });
                        notifyOutgoingStatus(userId, messageToSend);
                        continue;
                    }

                    const rawDelay = Number(payload.delayMs || 0);
                    if (Number.isFinite(rawDelay) && rawDelay > 0) {
                        customDelayMs = Math.min(Math.max(rawDelay, 500), 30000);
                    }

                    const sentDbMsg = await BaileysService.sendMessage(
                        accountId,
                        recipient,
                        payload.text,
                        payload.media
                    );

                    await messageToSend.update({ status: 'sent', errorMessage: null });
                    notifyOutgoingStatus(userId, messageToSend, sentDbMsg?.messageId || null);
                    if (customDelayMs > 0) {
                        const jitter = Math.floor(Math.random() * 1000);
                        nextAllowedSendAt.set(accountId, Date.now() + customDelayMs + jitter);
                    }
                } catch (error) {
                    const msg = String(error?.message || '');
                    // Jika koneksi terputus tepat saat pengiriman, biarkan 'pending' untuk dicoba lagi
                    if (msg.includes('tidak aktif') || msg.includes('tidak terhubung')) {
                        logger.warn(`[Queue] Socket akun ${accountId} terputus saat mengirim ID ${messageToSend.id}, tetap pending.`);
                        continue;
                    }
                    logger.error(`Gagal mengirim pesan antrian ID ${messageToSend.id}:`, error);
                    await messageToSend.update({
                        status: 'failed',
                        errorMessage: error.message,
                    });
                    notifyOutgoingStatus(userId, messageToSend);
                    if (customDelayMs > 0) {
                        nextAllowedSendAt.set(accountId, Date.now() + customDelayMs);
                    }
                }
            }
        }
    } catch (error) {
        logger.error('Terjadi error pada pekerja antrian:', error);
    } finally {
        isJobRunning = false;
    }
};

// ================== PERBAIKAN DI SINI ==================
// Fungsi rekursif untuk menjalankan pekerja dengan delay acak
const runWorker = async () => {
    try {
        await processQueue();
    } catch (err) {
        logger.error('Unhandled error di queue worker:', err);
    }

    const randomDelay = Math.floor(Math.random() * (MAX_DELAY - MIN_DELAY + 1)) + MIN_DELAY;
    setTimeout(runWorker, randomDelay);
};
// =======================================================

// Fungsi untuk memulai siklus pekerja antrian
const startQueueWorker = () => {
    logger.info(`Pekerja Antrian Pesan Keluar dimulai, dengan interval acak antara ${MIN_DELAY/1000} dan ${MAX_DELAY/1000} detik.`);
    runWorker(); // Mulai siklus pertama
};

// Antrean serial per (accountId, remoteJid) khusus eksekusi AI Agent (FR-04)
const agentSerialQueues = new Map();

const enqueueAgentTurn = (serialKey, taskFn) => {
    const key = String(serialKey);
    const previous = agentSerialQueues.get(key) || Promise.resolve();
    const next = previous
        .catch(() => { })
        .then(() => taskFn());

    agentSerialQueues.set(key, next);
    next.finally(() => {
        if (agentSerialQueues.get(key) === next) {
            agentSerialQueues.delete(key);
        }
    });
    return next;
};

module.exports = {
    startQueueWorker,
    enqueueAgentTurn,
};

