const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const { WhatsAppAccount, Message } = require('../../models');
const logger = require('../../config/logger');
const path = require('path');
const fs = require('fs');
const mime = require('mime-types');
const { sendWebhook } = require('../webhook.service');
const { emitToUser } = require('../socket.service');
const { upsertContact } = require('../contact.service');

const getBaileysService = () => require('../baileys.service');
const getAgentService = () => require('../agent.service');

const messageQueue = [];
let isProcessingQueue = false;

const processSingleMessage = async (messageData, accountId, emitSocketEvent, routingPlan = null, aiFallbackContext = null) => {
    try {
        const [dbMessage, created] = await Message.findOrCreate({
            where: {
                messageId: messageData.messageId,
                sessionId: messageData.sessionId
            },
            defaults: messageData
        });

        const account = await WhatsAppAccount.findByPk(accountId);

        if (!account) {
            logger.warn(`[SOCKET] Account ${accountId} tidak ditemukan, skip socket emit untuk isolasi tenant`);
            return;
        }

        emitToUser(account.userId, 'new-message', dbMessage.toJSON());

        const shouldSendWebhook = !routingPlan || routingPlan.sendWebhook !== false;
        if (shouldSendWebhook && (created || !dbMessage.webhookSent)) {
            logger.info(`Mengirim webhook untuk pesan: ID=${dbMessage.messageId}, SessionId=${dbMessage.sessionId}, Dari=${dbMessage.from}, Jenis=${dbMessage.type}`);
            const webhookSent = await sendWebhook('message.incoming', dbMessage.toJSON());

            if (webhookSent) {
                try {
                    await dbMessage.update({ webhookSent: true, processedAt: new Date() });
                    logger.info(`✅ Webhook berhasil dikirim untuk session ${messageData.sessionId}`);
                } catch (updateError) {
                    logger.error(`[processSingleMessage] GAGAL update webhookSent: ${updateError.message}`, updateError);
                }
            } else if (routingPlan?.fallbackAiOnWebhookFail && aiFallbackContext) {
                logger.info(`[Routing] Webhook gagal/kosong pada account=${account.id}, fallback ke AI Agent untuk ${aiFallbackContext.remoteJid}.`);
                await getAgentService().enqueueIncomingMessage({
                    account,
                    ...aiFallbackContext,
                });
            }
        }
    } catch (error) {
        logger.error(`[processSingleMessage] ERROR: messageId=${messageData.messageId}, sessionId=${messageData.sessionId}, error=${error.message}`);
        throw error;
    }
};

const processMessageQueue = async (emitSocketEvent, accountId) => {
    if (isProcessingQueue) return;
    isProcessingQueue = true;

    try {
        messageQueue.sort((a, b) => {
            const sessA = String(a?.messageData?.sessionId || '');
            const sessB = String(b?.messageData?.sessionId || '');
            if (sessA !== sessB) {
                return sessA.localeCompare(sessB);
            }
            return a.timestamp - b.timestamp;
        });

        while (messageQueue.length > 0) {
            const { messageData, accountId: itemAccountId, routingPlan, aiFallbackContext } = messageQueue.shift();

            try {
                await processSingleMessage(messageData, itemAccountId, emitSocketEvent, routingPlan, aiFallbackContext);
            } catch (error) {
                logger.error(`[QUEUE] ❌ Gagal memproses pesan: messageId=${messageData.messageId}, sessionId=${messageData.sessionId}`, error);
            }
        }
    } catch (error) {
        logger.error('Error saat memproses queue:', error);
    } finally {
        isProcessingQueue = false;
        if (messageQueue.length > 0) {
            setImmediate(() => processMessageQueue(emitSocketEvent, accountId));
        }
    }
};

/**
 * Hapus file-file sementara secara berkala
 */
const cleanupTempFiles = () => {
    // REQ-23: Fix path from 'public/temp' to 'temp' (root level)
    const tempDir = path.join(__dirname, '..', '..', 'temp');
    if (!fs.existsSync(tempDir)) return;

    fs.readdir(tempDir, (err, files) => {
        if (err) {
            logger.error('Gagal membaca direktori temp:', err);
            return;
        }

        files.forEach(file => {
            const filePath = path.join(tempDir, file);
            try {
                const stats = fs.statSync(filePath);
                const now = new Date();
                const fileTime = new Date(stats.mtime);
                const diffMs = now - fileTime;
                const diffMins = Math.floor(diffMs / 60000);

                if (diffMins > 5) {
                    fs.unlinkSync(filePath);
                    logger.debug(`[Cleanup] Removed temp file: ${file}`);
                }
            } catch (error) {
                logger.error(`[Cleanup] Error processing file ${file}: ${error.message}`);
            }
        });
    });
};

// REQ-23: Add startup cleanup to clear old files on server start (crash recovery)
const startupCleanup = () => {
    const tempDir = path.join(__dirname, '..', '..', 'temp');
    if (!fs.existsSync(tempDir)) {
        try {
            fs.mkdirSync(tempDir, { recursive: true });
        } catch (error) {
            logger.error(`[Startup Cleanup] Error creating temp dir: ${error.message}`);
            return;
        }
    }

    const cutoff = Date.now() - 10 * 60 * 1000; // 10 minutes
    try {
        fs.readdirSync(tempDir).forEach(file => {
            try {
                const filePath = path.join(tempDir, file);
                const stats = fs.statSync(filePath);
                if (stats.mtimeMs < cutoff) {
                    fs.unlinkSync(filePath);
                    logger.info(`[Startup Cleanup] Removed old temp file: ${file}`);
                }
            } catch (error) {
                logger.debug(`[Startup Cleanup] Error on file ${file}: ${error.message}`);
            }
        });
    } catch (error) {
        logger.error(`[Startup Cleanup] Error: ${error.message}`);
    }
};

startupCleanup();
cleanupTempFiles();
const cleanupInterval = setInterval(cleanupTempFiles, 21600000); // 6 hours
if (typeof cleanupInterval.unref === 'function') cleanupInterval.unref();

const getMediaFromMessage = (message, messageType) => {
    if (!message || !messageType) return null;

    let media = message[messageType];

    if (messageType.includes('WithCaptionMessage')) {
        if (media?.message) {
            const nestedType = messageType.replace('WithCaptionMessage', 'Message');
            if (media.message[nestedType]) {
                return media.message[nestedType];
            }

            for (const key in media.message) {
                if (media.message[key] &&
                    (media.message[key].url || media.message[key].mediaKey || media.message[key].mimetype ||
                        media.message[key].fileSha256 || media.message[key].fileEncSha256)) {
                    return media.message[key];
                }
            }
        }
    }

    if (media && (media.url || media.mediaKey || media.mimetype || media.fileSha256 || media.fileEncSha256)) {
        return media;
    }

    return media;
};

const getMessageType = (message) => {
    if (!message) return null;

    const isValidMediaObject = (obj) => {
        return obj && (obj.url || obj.mediaKey || obj.mimetype || obj.fileSha256 || obj.fileEncSha256);
    };

    const mediaTypes = [
        'imageMessage', 'videoMessage', 'documentMessage', 'audioMessage',
        'documentWithCaptionMessage', 'imageWithCaptionMessage', 'videoWithCaptionMessage'
    ];

    for (const type of mediaTypes) {
        if (message[type]) {
            if (isValidMediaObject(message[type])) {
                return type;
            }

            if (type.includes('WithCaptionMessage') && message[type]?.message) {
                const nestedType = type.replace('WithCaptionMessage', 'Message');
                if (message[type].message[nestedType]) {
                    if (isValidMediaObject(message[type].message[nestedType])) {
                        return type;
                    }
                }

                for (const key in message[type].message) {
                    if (mediaTypes.includes(key) && isValidMediaObject(message[type].message[key])) {
                        return type;
                    }
                }
            }
        }
    }

    if (message.extendedTextMessage) return 'extendedTextMessage';
    if (message.conversation) return 'conversation';

    for (const key in message) {
        if (typeof message[key] === 'object' && message[key] !== null) {
            const nestedMediaType = getMessageType(message[key]);
            if (mediaTypes.includes(nestedMediaType)) {
                return nestedMediaType;
            }
        }
    }

    const keys = Object.keys(message);
    for (const key of keys) {
        if (!['messageContextInfo', 'mentionedJid', 'stanzaId', 'participant', 'senderKeyDistributionMessage'].includes(key)) {
            return key;
        }
    }
    return keys.length > 0 ? keys[0] : null;
};

const extractUnixTimestamp = (ts) => {
    if (!ts) return Math.floor(Date.now() / 1000);
    if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
    if (typeof ts.toNumber === 'function') return ts.toNumber();
    const num = Number(ts);
    return Number.isFinite(num) ? num : Math.floor(Date.now() / 1000);
};

const handleSingleUpsertMessage = async (msg, mType, sock, accountId, account, emitSocketEvent) => {
    if (!msg || !msg.key || !msg.key.remoteJid) return;
    if (msg.key.remoteJid === 'status@broadcast') return;
    if (!msg.message) return;

    const isGroupMessage = msg.key.remoteJid.includes('@g.us');
    if (msg.key.fromMe) {
        if (mType === 'notify' && !msg.message.protocolMessage && !msg.message.reactionMessage) {
            const msgId = msg.key.id;
            const BaileysService = getBaileysService();
            let sentByBot = BaileysService.isKnownOutgoingId(msgId);
            if (!sentByBot && msgId) {
                const dbSent = await Message.findOne({
                    where: { accountId, messageId: msgId, direction: 'outgoing' },
                    attributes: ['id'],
                    raw: true,
                });
                sentByBot = Boolean(dbSent);
            }
            if (!sentByBot) {
                await getAgentService().recordHumanTakeover({ account, remoteJid: msg.key.remoteJid });
            }
        }
        return;
    }

    const messageType = getMessageType(msg.message);
    if (!messageType) {
        logger.warn(`Pesan ${msg.key.id} tidak memiliki tipe konten yang bisa diproses, diabaikan.`);
        return;
    }

    let content = msg.message.conversation || msg.message.extendedTextMessage?.text || null;
    let mediaUrl = null;
    let mediaOriginalName = null;

    const mediaMessageTypes = [
        'imageMessage', 'videoMessage', 'documentMessage', 'audioMessage',
        'documentWithCaptionMessage', 'imageWithCaptionMessage', 'videoWithCaptionMessage'
    ];

    if (mediaMessageTypes.includes(messageType)) {
        let media = getMediaFromMessage(msg.message, messageType);

        if (!media) {
            logger.warn(`Pesan ${msg.key.id} terdeteksi sebagai media (${messageType}) tapi objek medianya kosong, diabaikan.`);
            return;
        }

        content = media.caption || content || (msg.message[messageType]?.message?.extendedTextMessage?.text) || null;
        mediaOriginalName = media.fileName || (media.originalFilename) || 'file';

        try {
            const buffer = await downloadMediaMessage(msg, 'buffer', {});
            const tempDir = path.join(__dirname, '..', '..', 'temp');
            if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

            let extension = 'bin';
            if (media.mimetype && typeof media.mimetype === 'string') {
                extension = mime.extension(media.mimetype) || 'bin';
            } else if (media.fileName || media.originalFilename) {
                const candidate = String(media.fileName || media.originalFilename);
                const ext = path.extname(candidate).toLowerCase().replace(/^\./, '');
                if (/^[a-z0-9]{1,8}$/.test(ext)) extension = ext;
            }

            const safeMessageId = String(msg.key.id || 'media')
                .replace(/[^a-zA-Z0-9]/g, '')
                .substring(0, 20) || 'media';
            const fileName = `${Date.now()}-${safeMessageId}.${extension}`;
            const tempFilePath = path.join(tempDir, fileName);

            fs.writeFileSync(tempFilePath, buffer);
            const baseUrl = (process.env.BASE_URL || '').replace(/\/$/, '');
            mediaUrl = baseUrl
                ? `${baseUrl}/api/media/temp/${fileName}`
                : `/api/media/temp/${fileName}`;

            const deleteTimer = setTimeout(() => {
                if (fs.existsSync(tempFilePath)) {
                    try {
                        fs.unlinkSync(tempFilePath);
                        logger.info(`File sementara dihapus: ${tempFilePath}`);
                    } catch (unlinkError) {
                        logger.error(`Gagal menghapus file sementara ${tempFilePath}:`, unlinkError);
                    }
                }
            }, 300000);
            if (typeof deleteTimer.unref === 'function') deleteTimer.unref();

        } catch (error) {
            logger.error(`Gagal mengunduh media untuk pesan ${msg.key.id}:`, error);
        }
    }

    const sender = isGroupMessage ? msg.key.participant : msg.key.remoteJid;
    const selfJid = sock.user?.id
        ? `${sock.user.id.split(':')[0].split('@')[0]}@s.whatsapp.net`
        : account.sessionId;
    const unixTs = extractUnixTimestamp(msg.messageTimestamp);

    const messageData = {
        messageId: msg.key.id,
        direction: 'incoming',
        from: msg.key.remoteJid,
        to: selfJid,
        content: content,
        type: messageType,
        status: 'received',
        timestamp: new Date(unixTs * 1000),
        accountId: accountId,
        sessionId: account.sessionId,
        mediaUrl: mediaUrl,
        mediaOriginalName: mediaOriginalName,
        groupId: isGroupMessage ? msg.key.remoteJid : null,
        senderId: sender || null,
        senderName: msg.pushName || null,
        webhookSent: false,
        processedAt: null,
    };

    if (sender) {
        upsertContact({
            userId: account.userId,
            accountId,
            jid: sender,
            name: msg.pushName || null,
            source: 'pushName',
        });
    }
    if (isGroupMessage) {
        upsertContact({
            userId: account.userId,
            accountId,
            jid: msg.key.remoteJid,
            type: 'group',
            source: 'group-metadata',
        });
    }

    const hasMedia = mediaMessageTypes.includes(messageType);
    const trimmedText = content && content.trim() ? content.trim() : '';
    const aiContext = {
        sock,
        msg,
        remoteJid: msg.key.remoteJid,
        text: trimmedText,
        isGroup: isGroupMessage,
    };

    let routingPlan = { sendWebhook: Boolean(account.webhookUrl), runAi: false, fallbackAiOnWebhookFail: false };
    if (mType === 'notify') {
        routingPlan = await getAgentService().evaluateIncomingRouting({
            account,
            sock,
            msg,
            remoteJid: msg.key.remoteJid,
            text: trimmedText,
            isGroup: isGroupMessage,
            hasMedia,
        });
    }

    messageQueue.push({
        messageData,
        accountId,
        timestamp: Date.now(),
        routingPlan,
        aiFallbackContext: aiContext,
    });
    processMessageQueue(emitSocketEvent, accountId);

    if (routingPlan.runAi && trimmedText && !hasMedia) {
        getAgentService().enqueueIncomingMessage({
            account,
            ...aiContext,
        });
    }
};

/**
 * Fungsi untuk menangani pesan yang masuk (termasuk dari grup)
 */
const handleMessageUpsert = async (m, sock, accountId, emitSocketEvent) => {
    try {
        if (!m || !Array.isArray(m.messages) || m.messages.length === 0) return;
        if (m.type !== 'notify' && m.type !== 'append') return;

        const account = await WhatsAppAccount.findByPk(accountId);
        if (!account) {
            logger.warn(`Akun dengan ID ${accountId} tidak ditemukan saat memproses pesan masuk.`);
            return;
        }

        for (const msg of m.messages) {
            try {
                await handleSingleUpsertMessage(msg, m.type, sock, accountId, account, emitSocketEvent);
            } catch (msgError) {
                logger.error(`Gagal memproses satu pesan di batch upsert akun ${accountId}:`, msgError);
            }
        }
    } catch (error) {
        logger.error('Terjadi error tak terduga di handleMessageUpsert:', error);
    }
};

module.exports = { handleMessageUpsert };
