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
const { emitSocketEvent, emitToUser } = require('./socket.service');

const sessions = new Map();
const connectionsInProgress = new Set();
const SESSIONS_DIR = path.join(__dirname, '..', 'whatsapp-sessions');

const reconnectionAttempts = new Map();

// Pembatalan oleh pengguna (tombol Batal / Disconnect).
// - cancelledAccounts: akun yang baru saja dibatalkan. Connect baru dari
//   pengguna menghapusnya, tapi timer reconnect otomatis TIDAK boleh.
// - cancelledSockets: socket yang sudah dibatalkan; event telat darinya diabaikan.
// - reconnectTimers: handle setTimeout reconnect per akun, supaya bisa dibatalkan.
const cancelledAccounts = new Set();
const cancelledSockets = new WeakSet();
const reconnectTimers = new Map();

// Matikan socket Baileys secara paksa. logout() saja tidak cukup saat QR:
// sering menggantung dan socket tetap hidup sehingga QR baru terus datang.
const closeSocket = (sock) => {
    if (!sock) return;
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
        if (cancelledAccounts.has(accountId)) {
            logger.info(`Reconnect akun ${accountId} dibatalkan (pengguna membatalkan koneksi).`);
            return;
        }
        const acc = await WhatsAppAccount.findByPk(accountId);
        if (acc) {
            BaileysService.connect(accountId, true);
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
            // Akun 'connecting'/'qr-code' saat boot sudah basi: socket lamanya
            // mati saat restart, jadi reset ke 'disconnected' (QR ikut dihapus).
            await WhatsAppAccount.update({ status: 'disconnected', qrCode: null }, { where: { status: ['connecting', 'qr-code'] } });

            const accountsToRestore = await WhatsAppAccount.findAll({ where: { status: 'connected' } });
            logger.info(`Ditemukan ${accountsToRestore.length} akun yang sebelumnya terhubung untuk dipulihkan.`);
            accountsToRestore.forEach(account => this.connect(account.id, true));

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

    static async createSocket(normalizedAccountId, isRestore = false) {
        const sessionDir = resolveSessionDir(normalizedAccountId);

        // Keep existing credentials; a fresh socket should not invalidate a live session.
        if (!fs.existsSync(sessionDir)) {
            fs.mkdirSync(sessionDir, { recursive: true });
        }

        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

        // fetchLatestBaileysVersion() bisa mengembalikan versi basi walau klaim isLatest: true,
        // dan WhatsApp menolak versi basi itu dengan 405. Pakai versi live dari web.whatsapp.com.
        let waVersion = await fetchLatestWaWebVersion();
        if (!waVersion.isLatest || waVersion.error) {
            logger.warn(`Gagal mengambil versi WA Web live, fallback ke fetchLatestBaileysVersion.`);
            waVersion = await fetchLatestBaileysVersion();
        }
        const { version, isLatest } = waVersion;
        logger.info(`Menggunakan Baileys versi: ${version.join('.')}, Terbaru: ${isLatest}`);

        const sock = makeWASocket({
            version,
            auth: state,
            printQRInTerminal: false,
            browser: Browsers.windows('Chrome'),
            logger: pino({ level: 'silent' }),
        });

        sessions.set(normalizedAccountId, sock);

        // Batal ditekan saat socket masih disiapkan (sebelum sessions.set):
        // jangan biarkan socket baru ini hidup — matikan dan bersihkan.
        if (cancelledAccounts.has(normalizedAccountId)) {
            closeSocket(sock);
            sessions.delete(normalizedAccountId);
            if (fs.existsSync(sessionDir)) {
                fs.rmSync(sessionDir, { recursive: true, force: true });
            }
            logger.info(`Socket akun ${normalizedAccountId} langsung dimatikan (dibatalkan saat disiapkan).`);
            return;
        }

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', async (update) => {
            // Abaikan semua event telat dari socket/akun yang sudah dibatalkan
            // pengguna — tanpa ini, QR baru yang datang telat menghidupkan
            // lagi status 'qr-code' setelah Batal ditekan.
            if (cancelledSockets.has(sock) || cancelledAccounts.has(normalizedAccountId)) {
                return;
            }

            const { connection, lastDisconnect } = update;

            if (connection === 'close' && sessions.get(normalizedAccountId) === sock) {
                sessions.delete(normalizedAccountId);
            }

            await handleConnectionUpdate(update, sock, normalizedAccountId, sessionDir, emitToUser);

            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;

                if (statusCode === 515) {
                    logger.warn(`Terjadi Stream Error (515) untuk akun ${normalizedAccountId}. Mencoba menyambung kembali secara otomatis...`);
                    scheduleReconnect(normalizedAccountId, 5000);
                    return;
                }

                const isPermanentDisconnection =
                    statusCode === DisconnectReason.loggedOut ||
                    statusCode === DisconnectReason.connectionReplaced;

                if (isPermanentDisconnection) {
                    logger.error(`Koneksi untuk akun ${normalizedAccountId} ditutup permanen. Sesi akan dihapus.`);
                    await BaileysService.disconnect(normalizedAccountId);
                } else {
                    if (isRestore) {
                        let attemptCount = reconnectionAttempts.get(normalizedAccountId) || 0;
                        attemptCount++;
                        reconnectionAttempts.set(normalizedAccountId, attemptCount);

                        const baseDelay = 5000;
                        const maxDelay = 300000;
                        const delay = Math.min(baseDelay * Math.pow(2, attemptCount - 1), maxDelay);

                        logger.info(`Mencoba menyambungkan ulang akun ${normalizedAccountId} dalam ${delay/1000} detik... (usaha ke-${attemptCount})`);

                        scheduleReconnect(normalizedAccountId, delay);
                    } else {
                        logger.warn(`Koneksi untuk sesi baru ${normalizedAccountId} gagal. Menunggu tindakan pengguna.`);
                        const failedAccount = await WhatsAppAccount.findByPk(normalizedAccountId);
                        if (failedAccount) {
                            await failedAccount.update({ status: 'disconnected', qrCode: null });
                            emitToUser(failedAccount.userId, 'status-change', { accountId: normalizedAccountId, status: 'disconnected' });
                        }
                    }
                }
            } else if (connection === 'open') {
                reconnectionAttempts.delete(normalizedAccountId);
                const account = await WhatsAppAccount.findByPk(normalizedAccountId);
                if (account) {
                    isRestore = true;
                    // Standarisasi kontak: petakan LID tanpa nomor HP di latar
                    // (sekali per koneksi, bounded) agar nama ikut buku alamat.
                    scheduleLidRefreshAfterConnect({ userId: account.userId, accountId: normalizedAccountId, sock });
                }
            }
        });

        sock.ev.on('messages.upsert', (m) => handleMessageUpsert(m, sock, normalizedAccountId, emitSocketEvent));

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

        // Tandai dibatalkan DULU (sebelum logout): event telat dan timer
        // reconnect tidak boleh menghidupkan lagi akun ini.
        cancelledAccounts.add(normalizedAccountId);
        clearReconnectTimer(normalizedAccountId);

        const sock = sessions.get(normalizedAccountId);
        if (sock) {
            cancelledSockets.add(sock);
            // Logout hanya bila sesi sudah terautentikasi (sock.user terisi).
            // Saat QR/connecting belum ada sesi yang bisa di-logout — logout
            // hanya menggantung dan menahan Batal sampai race 2 dtk habis.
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
            // logout() saat QR sering menggantung tanpa mematikan socket;
            // tanpa tutup paksa, QR baru terus datang dan status kembali 'qr-code'.
            closeSocket(sock);
        }
        sessions.delete(normalizedAccountId);
        reconnectionAttempts.delete(normalizedAccountId);

        const sessionDir = resolveSessionDir(normalizedAccountId);
        if (fs.existsSync(sessionDir)) {
            fs.rmSync(sessionDir, { recursive: true, force: true });
        }

        await WhatsAppAccount.update({ status: 'disconnected', qrCode: null }, { where: { id: normalizedAccountId } });

        const account = await WhatsAppAccount.findByPk(normalizedAccountId);
        if (account) {
            emitToUser(account.userId, 'status-change', { accountId: normalizedAccountId, status: 'disconnected' });
        } else {
            emitSocketEvent('status-change', { accountId: normalizedAccountId, status: 'disconnected' });
        }

        logger.info(`Akun ${normalizedAccountId} berhasil diputuskan koneksinya dan sesi dibersihkan.`);
        return true;
    }

    static async sendMessage(accountId, to, text, media = null) {
        try {
            const sock = sessions.get(accountId);
            const account = await WhatsAppAccount.findByPk(accountId);

            if (!sock || account.status !== 'connected') {
                throw new Error(`Akun ${accountId} tidak terhubung.`);
            }

            if (!sock?.ws?.isOpen) {
                throw new Error(`Koneksi untuk akun ${accountId} tidak aktif saat akan mengirim pesan.`);
            }

            let messagePayload;

            if (media && (media.url || media.data || media.buffer)) {
                const caption = text || '';

                if (media.url) {
                    if (media.type === 'image') messagePayload = { image: { url: media.url }, caption };
                    else if (media.type === 'document') messagePayload = { document: { url: media.url }, fileName: media.fileName || 'document', caption };
                    else if (media.type === 'video') messagePayload = { video: { url: media.url }, caption };
                    else throw new Error('Tipe media via URL tidak didukung.');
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
                    throw new Error('Objek media tidak valid. Harus memiliki "url", "data", atau "buffer".');
                }
            }
            else if (text) {
                messagePayload = { text };
            }
            else {
                throw new Error('Pesan harus memiliki teks atau media.');
            }

            const result = await sock.sendMessage(to, messagePayload);

            const messageData = {
                messageId: result.key.id,
                direction: 'outgoing',
                from: sock.user.id.split(':')[0] + '@s.whatsapp.net',
                to: to,
                content: text,
                type: media ? media.type : 'text',
                status: 'sent',
                timestamp: new Date(),
                accountId,
                sessionId: account.sessionId,
                groupId: null,
                senderId: null,
                webhookSent: true,
                processedAt: new Date(),
            };
            const dbMessage = await Message.create(messageData);

            if (account) {
                emitToUser(account.userId, 'new-message', dbMessage.toJSON());
            } else {
                emitSocketEvent('new-message', dbMessage.toJSON());
            }

            return dbMessage;
        } catch (error) {
            logger.error(`[Baileys Service] Gagal mengirim pesan:`, error);
            throw error;
        }
    }
}

module.exports = BaileysService;
