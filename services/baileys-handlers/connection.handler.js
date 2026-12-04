const { DisconnectReason } = require('@whiskeysockets/baileys');
const { WhatsAppAccount } = require('../../models');
const logger = require('../../config/logger');
const fs = require('fs');
const qrcode = require('qrcode');
const { emitToAdmins } = require('../socket.service');

// ================== LOG DEBUG DITAMBAHKAN DI SINI ==================
const handleConnectionUpdate = async (update, sock, accountId, sessionDir, emitToUser) => {
    try {
        const { connection, lastDisconnect, qr } = update;
        const account = await WhatsAppAccount.findByPk(accountId);
        if (!account) return;

        if (qr) {
            try {
                const qrCodeDataUrl = await qrcode.toDataURL(qr);
                await account.update({ status: 'qr-code', qrCode: qrCodeDataUrl });
                emitToUser(account.userId, 'qr-code', { accountId, qrCode: qrCodeDataUrl });
                emitToAdmins('admin-device-status', { accountId, status: 'qr-code' });
                logger.info(`QR code dibuat untuk akun ${accountId}.`);
            } catch (e) {
                logger.error(`Gagal membuat QR code untuk akun ${accountId}`, e);
            }
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const reasonMsg = lastDisconnect?.error?.message || 'unknown';

            const isPermanentDisconnection =
                statusCode === DisconnectReason.loggedOut ||
                statusCode === DisconnectReason.connectionReplaced;

            if (isPermanentDisconnection) {
                logger.error(`Koneksi akun ${accountId} terputus permanen (statusCode=${statusCode}, reason=${reasonMsg}). Sesi akan dihapus.`);
                if (fs.existsSync(sessionDir)) {
                    fs.rmSync(sessionDir, { recursive: true, force: true });
                }
                await account.update({ status: 'disconnected', qrCode: null });
                emitToUser(account.userId, 'status-change', { accountId, status: 'disconnected' });
                emitToAdmins('admin-device-status', { accountId, status: 'disconnected' });
            } else {
                logger.warn(`Koneksi untuk akun ${accountId} terputus (statusCode=${statusCode ?? 'none'}, reason=${reasonMsg}). Status akan dicoba pulihkan.`);
            }
        } else if (connection === 'open') {
            await account.update({ status: 'connected', qrCode: null, lastConnectedAt: new Date() });
            emitToUser(account.userId, 'status-change', { accountId, status: 'connected' });
            emitToAdmins('admin-device-status', { accountId, status: 'connected' });
            logger.info(`Akun WhatsApp ${accountId} berhasil terhubung.`);
        } else if (connection === 'connecting') {
            await account.update({ status: 'connecting' });
            emitToUser(account.userId, 'status-change', { accountId, status: 'connecting' });
            emitToAdmins('admin-device-status', { accountId, status: 'connecting' });
            logger.info(`Akun WhatsApp ${accountId} sedang mencoba terhubung...`);
        }
    } catch (error) {
        logger.error(`Error pada handleConnectionUpdate akun ${accountId}:`, error);
    }
};
// ====================================================================

module.exports = { handleConnectionUpdate };
