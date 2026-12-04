const {
    default: makeWASocket,
    useMultiFileAuthState,
    Browsers,
    DisconnectReason,
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion
} = require('@whiskeysockets/baileys');
const path = require('path');
const pino = require('pino');
const fs = require('fs');
const { handleConnectionUpdate } = require('./baileys-handlers/connection.handler');
const { handleMessageUpsert } = require('./baileys-handlers/message.handler');
const { handleContactsUpsert } = require('./baileys-handlers/contact.handler');
const { handleHistorySync } = require('./baileys-handlers/history.handler');
const { handlePhoneNumberShare } = require('./baileys-handlers/phone-share.handler');
const { scheduleLidRefreshAfterConnect } = require('./lid-refresh.service');
const { WhatsAppAccount, Message } = require('../models');
const logger = require('../config/logger');
const { emitSocketEvent, emitToUser, emitToAdmins } = require('./socket.service');

const sessions = new Map();
const connectionsInProgress = new Set();
const SESSIONS_DIR = path.join(__dirname, '..', 'whatsapp-sessions');

const reconnectionAttempts = new Map();
const connectionGenerations = new Map();
const knownOutgoingIds = new Map(); // messageId -> expiresAt ms (anti race-condition Human Takeover)
const KNOWN_OUTGOING_TTL_MS = 10 * 60 * 1000;

const pruneKnownOutgoingIds = (now = Date.now()) => {
    if (knownOutgoingIds.size < 200) return;
    for (const [id, exp] of knownOutgoingIds.entries()) {
        if (exp <= now) knownOutgoingIds.delete(id);
    }
};

const markKnownOutgoingId = (messageId) => {
    if (!messageId) return;
    const now = Date.now();
    pruneKnownOutgoingIds(now);
    knownOutgoingIds.set(String(messageId), now + KNOWN_OUTGOING_TTL_MS);
};

const isKnownOutgoingId = (messageId) => {
    if (!messageId) return false;
    const exp = knownOutgoingIds.get(String(messageId));
    if (!exp) return false;
    if (exp <= Date.now()) {
        knownOutgoingIds.delete(String(messageId));
        return false;
    }
    return true;
};

const RECEIPT_RANK = { pending: 0, sent: 1, delivered: 2, read: 3 };

/**
 * Konversi status ack numerik Baileys (2=SERVER_ACK, 3=DELIVERY_ACK, 4=READ, 5=PLAYED)
 * menjadi label internal tanpa menurunkan peringkat status sebelumnya.
 */
const mapReceiptStatus = (rawStatus, currentStatus = 'sent') => {
    const code = Number(rawStatus);
    let candidate = null;
    if (code >= 4) candidate = 'read';
    else if (code === 3) candidate = 'delivered';
    else if (code === 2) candidate = 'sent';
    if (!candidate) return null;

    const currentRank = RECEIPT_RANK[currentStatus] ?? 0;
    const nextRank = RECEIPT_RANK[candidate] ?? 0;
    return nextRank > currentRank ? candidate : null;
};

const applyMessageReceiptUpdate = async (accountId, messageId, remoteJid, rawStatus) => {
    if (!messageId) return;
    try {
        const msgRow = await Message.findOne({
            where: { accountId, messageId: String(messageId), direction: 'outgoing' },
        });
        if (!msgRow) return;
        const nextStatus = mapReceiptStatus(rawStatus, msgRow.status);
        if (!nextStatus) return;

        await msgRow.update({ status: nextStatus });
        const account = await WhatsAppAccount.findByPk(accountId, { attributes: ['userId'], raw: true });
        if (account?.userId) {
            emitToUser(account.userId, 'message-receipt-update', {
                accountId,
                messageId: String(messageId),
                remoteJid: remoteJid || msgRow.to,
                status: nextStatus,
            });
        }
    } catch (err) {
        logger.debug(`[Receipt] Gagal update status receipt pesan ${messageId}:`, err.message);
    }
};

// Suppress raw Signal SessionEntry console dumps from libsignal (prevents privKey/rootKey log leakage)
const origConsoleInfo = console.info;
const origConsoleWarn = console.warn;
console.info = (...args) => {
    if (typeof args[0] === 'string' && (args[0].startsWith('Closing session:') || args[0].startsWith('Opening session:'))) {
        return;
    }
    return origConsoleInfo.apply(console, args);
};
console.warn = (...args) => {
    if (typeof args[0] === 'string' && (args[0].startsWith('Session already closed') || args[0].startsWith('Session already open'))) {
        return;
    }
    return origConsoleWarn.apply(console, args);
};

// Cache WA Web version for 6 hours to avoid version churn & HTTP overhead on every reconnect
let cachedWaVersion = null;
let cachedWaVersionAt = 0;
const WA_VERSION_CACHE_MS = 6 * 60 * 60 * 1000;

const getCachedWaVersion = async () => {
    const now = Date.now();
    if (cachedWaVersion && (now - cachedWaVersionAt) < WA_VERSION_CACHE_MS) {
        return cachedWaVersion;
    }
    let waVersion = await fetchLatestWaWebVersion();
    if (!waVersion.isLatest || waVersion.error) {
        logger.warn(`Gagal mengambil versi WA Web live, fallback ke fetchLatestBaileysVersion.`);
        waVersion = await fetchLatestBaileysVersion();
    }
    cachedWaVersion = waVersion;
    cachedWaVersionAt = now;
    return waVersion;
};

// Pembatalan oleh pengguna (tombol Batal / Disconnect).
const cancelledAccounts = new Set();
const cancelledSockets = new WeakSet();
const reconnectTimers = new Map();

const closeSocket = (sock) => {
    if (!sock) return;
    try { if (sock.ev && typeof sock.ev.removeAllListeners === 'function') sock.ev.removeAllListeners(); } catch (e) { /* abaikan */ }
    try { if (typeof sock.end === 'function') sock.end(); } catch (e) { /* abaikan */ }
    try { if (sock.ws) sock.ws.close(); } catch (e) { /* abaikan */ }
};

const clearReconnectTimer = (accountId) => {
    const timer = reconnectTimers.get(accountId);
    if (timer) {
        clearTimeout(timer);
        reconnectTimers.delete(accountId);
    }
};

// Jadwalkan reconnect otomatis, tapi batalkan bila pengguna sudah membatalkan.
const scheduleReconnect = (accountId, delayMs) => {
    clearReconnectTimer(accountId);
    const timer = setTimeout(async () => {
        reconnectTimers.delete(accountId);
        try {
            if (cancelledAccounts.has(accountId)) {
                logger.info(`Reconnect akun ${accountId} dibatalkan (pengguna membatalkan koneksi).`);
                return;
            }
            const acc = await WhatsAppAccount.findByPk(accountId);
            if (acc) {
                await BaileysService.connect(accountId, true);
            }
        } catch (err) {
            logger.error(`Gagal menjalankan reconnect terjadwal untuk akun ${accountId}:`, err);
        }
    }, delayMs);
    reconnectTimers.set(accountId, timer);
};

const parseAccountId = (accountId) => {
    if (!/^\d+$/.test(String(accountId))) {
        throw new Error('accountId tidak valid.');
    }

    return parseInt(accountId, 10);
};

const resolveSessionDir = (accountId) => {
    const normalizedId = parseAccountId(accountId);
    const baseDir = path.resolve(SESSIONS_DIR);
    const sessionDir = path.resolve(baseDir, `session-${normalizedId}`);

    if (!sessionDir.startsWith(`${baseDir}${path.sep}`)) {
        throw new Error('Path sesi tidak valid.');
    }

    return sessionDir;
};

class BaileysService {
    static async init() {
        try {
            // Reset sesi QR basi ke 'disconnected'; namun jika 'connecting' sudah punya creds terautentikasi (me.id), pulihkan.
            await WhatsAppAccount.update({ status: 'disconnected', qrCode: null }, { where: { status: 'qr-code' } });

            const connectingAccounts = await WhatsAppAccount.findAll({ where: { status: 'connecting' } });
            const restoreIds = new Set();
            for (const acc of connectingAccounts) {
                let hasRegisteredCreds = false;
                try {
                    const credsPath = path.join(resolveSessionDir(acc.id), 'creds.json');
                    if (fs.existsSync(credsPath)) {
                        const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
                        hasRegisteredCreds = Boolean(creds?.me?.id);
                    }
                } catch (_) { /* abaikan */ }
                if (hasRegisteredCreds) {
                    restoreIds.add(acc.id);
                } else {
                    await acc.update({ status: 'disconnected', qrCode: null });
                }
            }

            const connectedAccounts = await WhatsAppAccount.findAll({ where: { status: 'connected' } });
            for (const acc of connectedAccounts) restoreIds.add(acc.id);

            logger.info(`Ditemukan ${restoreIds.size} akun yang sebelumnya terhubung untuk dipulihkan.`);
            restoreIds.forEach(id => this.connect(id, true));

        } catch (error) {
            logger.error('Gagal menginisialisasi layanan Baileys:', error);
        }
    }

    static async connect(accountId, isRestore = false, isUserInitiated = false) {
        const normalizedAccountId = parseAccountId(accountId);

        // Connect baru dari pengguna membatalkan pembatalan sebelumnya.
        // (Timer reconnect / restore TIDAK boleh menghapus tanda ini.)
        if (isUserInitiated) {
            cancelledAccounts.delete(normalizedAccountId);
        }

        if (sessions.has(normalizedAccountId)) {
            logger.warn(`Sesi untuk akun ${normalizedAccountId} sudah berjalan atau sedang terhubung, permintaan koneksi diabaikan.`);
            return;
        }

        if (connectionsInProgress.has(normalizedAccountId)) {
            logger.warn(`Koneksi untuk akun ${normalizedAccountId} sedang disiapkan, permintaan duplikat diabaikan.`);
            return;
        }

        connectionsInProgress.add(normalizedAccountId);
        try {
            return await this.createSocket(normalizedAccountId, isRestore);
        } finally {
            connectionsInProgress.delete(normalizedAccountId);
        }
    }

    static async clearStaleSession(accountId, replacementSocket = null, sessionMap = sessions) {
        const normalizedAccountId = parseAccountId(accountId);
        const existingSocket = sessionMap.get(normalizedAccountId);

        if (existingSocket && existingSocket !== replacementSocket) {
            cancelledSockets.add(existingSocket);
            if (typeof existingSocket.logout === 'function') {
                try {
                    await Promise.race([
                        existingSocket.logout(),
                        new Promise(resolve => setTimeout(resolve, 1000))
                    ]);
                } catch (_) { /* abaikan error logout socket basi */ }
            }
            closeSocket(existingSocket);
        }

        if (replacementSocket) {
            sessionMap.set(normalizedAccountId, replacementSocket);
        } else {
            sessionMap.delete(normalizedAccountId);
        }
    }

    static async createSocket(normalizedAccountId, isRestore = false) {
        const sessionDir = resolveSessionDir(normalizedAccountId);
        const generation = (connectionGenerations.get(normalizedAccountId) || 0) + 1;
        connectionGenerations.set(normalizedAccountId, generation);

        // Keep existing credentials; a fresh socket should not invalidate a live session.
        if (!fs.existsSync(sessionDir)) {
            fs.mkdirSync(sessionDir, { recursive: true });
        }

        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

        const waVersion = await getCachedWaVersion();
        const { version, isLatest } = waVersion;
        logger.info(`Menggunakan Baileys versi: ${version.join('.')}, Terbaru: ${isLatest}`);

        const sock = makeWASocket({
            version,
            auth: state,
            printQRInTerminal: false,
            browser: Browsers.windows('Chrome'),
            shouldSyncHistoryMessage: () => true,
            logger: pino({ level: 'silent' }),
            getMessage: async (key) => {
                try {
                    if (!key?.id) return undefined;
                    const found = await Message.findOne({
                        where: { messageId: key.id, accountId: normalizedAccountId },
                        attributes: ['content'],
                    });
                    return found?.content ? { conversation: found.content } : undefined;
                } catch (_) {
                    return undefined;
                }
            },
        });

        await this.clearStaleSession(normalizedAccountId, sock, sessions);

        // Batal ditekan saat socket masih disiapkan (sebelum sessions.set):
        // jangan biarkan socket baru ini hidup — matikan dan bersihkan.
        if (cancelledAccounts.has(normalizedAccountId) || connectionGenerations.get(normalizedAccountId) !== generation) {
            closeSocket(sock);
            if (sessions.get(normalizedAccountId) === sock) {
                sessions.delete(normalizedAccountId);
            }
            if (cancelledAccounts.has(normalizedAccountId) && fs.existsSync(sessionDir)) {
                fs.rmSync(sessionDir, { recursive: true, force: true });
            }
            logger.info(`Socket akun ${normalizedAccountId} langsung dimatikan (dibatalkan saat disiapkan).`);
            return;
        }

        sock.ev.on('creds.update', async () => {
            try {
                await saveCreds();
            } catch (err) {
                logger.error(`Gagal menyimpan kredensial akun ${normalizedAccountId}:`, err);
            }
        });

        sock.ev.on('connection.update', async (update) => {
            try {
                if (cancelledSockets.has(sock) || cancelledAccounts.has(normalizedAccountId)) {
                    return;
                }

                const { connection, lastDisconnect } = update;

                if (connection === 'close' && sessions.get(normalizedAccountId) === sock) {
                    sessions.delete(normalizedAccountId);
                    closeSocket(sock);
                }

                await handleConnectionUpdate(update, sock, normalizedAccountId, sessionDir, emitToUser);

                if (connection === 'close') {
                    const statusCode = lastDisconnect?.error?.output?.statusCode;
                    const reasonMsg = lastDisconnect?.error?.message || 'unknown';

                    if (statusCode === 515) {
                        logger.warn(`Stream Error (515) akun ${normalizedAccountId}. Reconnect otomatis...`);
                        scheduleReconnect(normalizedAccountId, 5000);
                        return;
                    }

                    const isPermanentDisconnection =
                        statusCode === DisconnectReason.loggedOut ||
                        statusCode === DisconnectReason.connectionReplaced;

                    if (isPermanentDisconnection) {
                        // connection.handler.js sudah membersihkan sessionDir, DB, dan emit status-change.
                        // Jangan panggil sock.logout() pada connectionReplaced karena dapat membatalkan sesi baru.
                        reconnectionAttempts.delete(normalizedAccountId);
                        clearReconnectTimer(normalizedAccountId);
                        logger.error(`Koneksi akun ${normalizedAccountId} ditutup permanen (statusCode=${statusCode}, reason=${reasonMsg}).`);
                    } else {
                        if (isRestore) {
                            let attemptCount = reconnectionAttempts.get(normalizedAccountId) || 0;
                            attemptCount++;
                            reconnectionAttempts.set(normalizedAccountId, attemptCount);

                            const baseDelay = 5000;
                            const maxDelay = 300000;
                            const delay = Math.min(baseDelay * Math.pow(2, attemptCount - 1), maxDelay);

                            logger.info(`Reconnect akun ${normalizedAccountId} dalam ${delay / 1000}s (statusCode=${statusCode ?? 'none'}, reason=${reasonMsg}, usaha ke-${attemptCount})`);
                            scheduleReconnect(normalizedAccountId, delay);
                        } else {
                            logger.warn(`Koneksi sesi baru ${normalizedAccountId} gagal (statusCode=${statusCode ?? 'none'}, reason=${reasonMsg}).`);
                            const failedAccount = await WhatsAppAccount.findByPk(normalizedAccountId);
                            if (failedAccount) {
                                await failedAccount.update({ status: 'disconnected', qrCode: null });
                                emitToUser(failedAccount.userId, 'status-change', { accountId: normalizedAccountId, status: 'disconnected' });
                                emitToAdmins('admin-device-status', { accountId: normalizedAccountId, status: 'disconnected' });
                            }
                        }
                    }
                } else if (connection === 'open') {
                    reconnectionAttempts.delete(normalizedAccountId);
                    const account = await WhatsAppAccount.findByPk(normalizedAccountId);
                    if (account) {
                        isRestore = true;
                        scheduleLidRefreshAfterConnect({ userId: account.userId, accountId: normalizedAccountId, sock });
                    }
                }
            } catch (err) {
                logger.error(`Error pada connection.update akun ${normalizedAccountId}:`, err);
            }
        });

        sock.ev.on('messages.upsert', (m) => handleMessageUpsert(m, sock, normalizedAccountId, emitSocketEvent));

        // Receipt WA Web: pantau ceklis 1 (sent), ceklis 2 (delivered), dan ceklis 2 biru (read/played).
        sock.ev.on('messages.update', async (updates) => {
            if (!Array.isArray(updates)) return;
            for (const item of updates) {
                if (item?.key?.fromMe && item.key.id && item.update?.status !== undefined) {
                    await applyMessageReceiptUpdate(
                        normalizedAccountId,
                        item.key.id,
                        item.key.remoteJid,
                        item.update.status
                    );
                }
            }
        });

        sock.ev.on('message-receipt.update', async (receipts) => {
            if (!Array.isArray(receipts)) return;
            for (const item of receipts) {
                if (!item?.key?.fromMe || !item.key.id || !item.receipt) continue;
                let ack = null;
                if (item.receipt.playedTimestamp || item.receipt.readTimestamp) ack = 4;
                else if (item.receipt.receiptTimestamp) ack = 3;
                if (ack !== null) {
                    await applyMessageReceiptUpdate(
                        normalizedAccountId,
                        item.key.id,
                        item.key.remoteJid,
                        ack
                    );
                }
            }
        });

        // Standarisasi kontak: simpan nama kontak dari HP (contacts.upsert/update).
        sock.ev.on('contacts.upsert', (contacts) => handleContactsUpsert(contacts, normalizedAccountId));
        sock.ev.on('contacts.update', (contacts) => handleContactsUpsert(contacts, normalizedAccountId));

        // Sinkron kontak PER SESI: history sync membawa daftar kontak + chat
        // (beserta nama dari buku alamat HP) setiap (re)connect. Tanpa ini,
        // burst kontak terlewat dan kontak hanya terisi dari pesan masuk.
        sock.ev.on('messaging-history.set', (history) => handleHistorySync(history, normalizedAccountId));

        // Pemetaan LID -> nomor HP: WhatsApp membagikan nomor si LID lewat
        // event ini (satu-satunya jalur live LID -> nomor; lihat handler).
        sock.ev.on('chats.phoneNumberShare', (share) => handlePhoneNumberShare(share, normalizedAccountId));
    }

    // Socket aktif untuk satu akun (dipakai resolver untuk groupMetadata).
    // null bila akun tidak terhubung saat ini.
    static getSocket(accountId) {
        try {
            return sessions.get(parseAccountId(accountId)) || null;
        } catch (e) {
            return null;
        }
    }

    static isSocketOpen(accountId) {
        const sock = this.getSocket(accountId);
        return !!(sock && sock.ws && sock.ws.isOpen);
    }
    
    static async disconnect(accountId) {
        const normalizedAccountId = parseAccountId(accountId);
        const disconnectGeneration = (connectionGenerations.get(normalizedAccountId) || 0) + 1;
        connectionGenerations.set(normalizedAccountId, disconnectGeneration);

        // Tandai dibatalkan DULU (sebelum logout): event telat dan timer
        // reconnect tidak boleh menghidupkan lagi akun ini.
        cancelledAccounts.add(normalizedAccountId);
        clearReconnectTimer(normalizedAccountId);

        const sock = sessions.get(normalizedAccountId);
        if (sock) {
            cancelledSockets.add(sock);
            sessions.delete(normalizedAccountId);
            if (sock.user) {
                try {
                    await Promise.race([
                        sock.logout(),
                        new Promise(resolve => setTimeout(resolve, 1000))
                    ]);
                } catch (e) {
                    logger.warn(`Terjadi error saat logout dari sesi ${normalizedAccountId}, mungkin sesi sudah tidak valid. Melanjutkan pembersihan...`);
                }
            }
            closeSocket(sock);
        }
        reconnectionAttempts.delete(normalizedAccountId);

        // Jika pengguna memulai connect() baru saat kita menunggu sock.logout(), jangan hapus sesi baru itu!
        if (connectionGenerations.get(normalizedAccountId) !== disconnectGeneration || !cancelledAccounts.has(normalizedAccountId)) {
            logger.info(`Disconnect akun ${normalizedAccountId} dibatalkan karena sesi baru sudah dimulai.`);
            return false;
        }

        const sessionDir = resolveSessionDir(normalizedAccountId);
        if (fs.existsSync(sessionDir)) {
            fs.rmSync(sessionDir, { recursive: true, force: true });
        }

        await WhatsAppAccount.update({ status: 'disconnected', qrCode: null }, { where: { id: normalizedAccountId } });

        const account = await WhatsAppAccount.findByPk(normalizedAccountId);
        if (account) {
            emitToUser(account.userId, 'status-change', { accountId: normalizedAccountId, status: 'disconnected' });
            emitToAdmins('admin-device-status', { accountId: normalizedAccountId, status: 'disconnected' });
        }

        logger.info(`Akun ${normalizedAccountId} berhasil diputuskan koneksinya dan sesi dibersihkan.`);
        return true;
    }

    static async sendMessage(accountId, to, text, media = null) {
        try {
            const normalizedAccountId = parseAccountId(accountId);
            const sock = sessions.get(normalizedAccountId);
            const account = await WhatsAppAccount.findByPk(normalizedAccountId);

            if (!sock || !account || account.status !== 'connected') {
                throw new Error(`Akun ${normalizedAccountId} tidak terhubung.`);
            }

            if (!sock?.ws?.isOpen) {
                throw new Error(`Koneksi untuk akun ${normalizedAccountId} tidak aktif saat akan mengirim pesan.`);
            }

            let messagePayload;

            if (media && (media.url || media.data || media.buffer)) {
                const caption = text || '';

                if (media.url) {
                    throw new Error('Pengiriman media via URL dinonaktifkan. Gunakan upload multipart /api/send-media.');
                }
                else if (media.data) {
                    if (typeof media.data !== 'string' || !media.data.match(/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)?$/)) {
                        throw new Error('Data media bukan merupakan string Base64 yang valid.');
                    }

                    const buffer = Buffer.from(media.data, 'base64');

                    if (!buffer || buffer.length === 0) {
                        throw new Error('Gagal membuat buffer dari data Base64.');
                    }

                    if (media.type === 'image') messagePayload = { image: buffer, caption, mimetype: media.mimetype || 'image/jpeg' };
                    else if (media.type === 'document') {
                        messagePayload = {
                            document: buffer,
                            mimetype: media.mimetype || 'application/octet-stream',
                            fileName: media.fileName || 'document.pdf',
                            caption
                        };
                    }
                    else if (media.type === 'video') {
                        messagePayload = {
                            video: buffer,
                            mimetype: media.mimetype || 'video/mp4',
                            caption
                        };
                    }
                    else if (media.type === 'audio') {
                        messagePayload = {
                            audio: buffer,
                            mimetype: media.mimetype || 'audio/mpeg',
                            caption
                        };
                    }
                    else throw new Error('Tipe media via Base64 tidak didukung.');
                }
                else if (media.buffer) {
                    if (!media.buffer || !Buffer.isBuffer(media.buffer)) {
                        throw new Error('Buffer media tidak valid.');
                    }

                    if (media.type === 'image') {
                        messagePayload = {
                            image: media.buffer,
                            caption,
                            mimetype: media.mimetype || 'image/jpeg'
                        };
                    }
                    else if (media.type === 'document') {
                        messagePayload = {
                            document: media.buffer,
                            mimetype: media.mimetype || 'application/octet-stream',
                            fileName: media.fileName || 'document.pdf',
                            caption
                        };
                    }
                    else if (media.type === 'video') {
                        messagePayload = {
                            video: media.buffer,
                            mimetype: media.mimetype || 'video/mp4',
                            caption
                        };
                    }
                    else if (media.type === 'audio') {
                        messagePayload = {
                            audio: media.buffer,
                            mimetype: media.mimetype || 'audio/mpeg',
                            caption
                        };
                    }
                    else throw new Error('Tipe media via Buffer tidak didukung.');
                }
                else {
                    throw new Error('Objek media tidak valid. Harus memiliki "data" atau "buffer".');
                }
            }
            else if (text) {
                messagePayload = { text };
            }
            else {
                throw new Error('Pesan harus memiliki teks atau media.');
            }

            const result = await sock.sendMessage(to, messagePayload);
            markKnownOutgoingId(result?.key?.id);
            const selfJid = sock.user?.id
                ? `${sock.user.id.split(':')[0].split('@')[0]}@s.whatsapp.net`
                : account.sessionId;

            const messageData = {
                messageId: result.key.id,
                direction: 'outgoing',
                from: selfJid,
                to: to,
                content: text,
                type: media ? media.type : 'text',
                status: 'sent',
                timestamp: new Date(),
                accountId: normalizedAccountId,
                sessionId: account.sessionId,
                groupId: null,
                senderId: null,
                webhookSent: true,
                processedAt: new Date(),
            };
            const dbMessage = await Message.create(messageData);

            emitToUser(account.userId, 'new-message', dbMessage.toJSON());

            return dbMessage;
        } catch (error) {
            logger.error(`[Baileys Service] Gagal mengirim pesan:`, error);
            throw error;
        }
    }

    static isKnownOutgoingId(messageId) {
        return isKnownOutgoingId(messageId);
    }

    static async sendPresenceUpdate(accountId, jid, presence = 'composing') {
        try {
            const normalizedAccountId = parseInt(accountId, 10);
            const sock = sessions.get(normalizedAccountId);
            if (!sock || !sock.user || !jid) return false;
            await sock.sendPresenceUpdate(presence, jid);
            return true;
        } catch (_) {
            return false;
        }
    }

    static mapReceiptStatus(rawStatus, currentStatus) {
        return mapReceiptStatus(rawStatus, currentStatus);
    }

    static getActiveSessionCount() {
        let openCount = 0;
        for (const sock of sessions.values()) {
            if (sock && sock.ws && sock.ws.isOpen) openCount++;
        }
        return openCount;
    }
}

module.exports = BaileysService;
