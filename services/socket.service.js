const logger = require('../config/logger');

let io = null;
const userSockets = new Map();
const adminSockets = new Set();

const initSocket = (socketInstance) => {
    io = socketInstance;

    io.on('connection', (socket) => {
        // T-03: Ambil userId dari server-side session (passport), BUKAN dari client payload
        const session = socket.request.session;
        const userId = session?.passport?.user;

        if (!userId) {
            logger.warn(`[SOCKET] Koneksi ditolak - tidak ada sesi valid untuk socket ${socket.id}`);
            socket.disconnect(true);
            return;
        }

        const socketUserId = String(userId);
        if (!userSockets.has(socketUserId)) {
            userSockets.set(socketUserId, new Set());
        }
        userSockets.get(socketUserId).add(socket.id);
        socket.userId = socketUserId;

        logger.info(`[SOCKET] Socket ${socket.id} terotentikasi untuk userId ${userId}`);

        // Replay the persisted device status so a QR emitted before this socket connected is not lost.
        const { WhatsAppAccount, User } = require('../models');
        User.findByPk(userId, { attributes: ['id', 'role'] }).then((foundUser) => {
            if (!foundUser) {
                logger.warn(`[SOCKET] User ${userId} tidak ditemukan, memutus socket ${socket.id}`);
                socket.disconnect(true);
                return null;
            }
            if (foundUser.role === 'admin' && socket.connected) {
                adminSockets.add(socket.id);
                socket.isAdminSocket = true;
            }
            return WhatsAppAccount.findAll({
                where: { userId },
                attributes: ['id', 'status', 'qrCode']
            });
        }).then(devices => {
            if (devices && socket.connected) {
                socket.emit('device-states', devices.map(({ id, status, qrCode }) => ({ id, status, qrCode })));
            }
        }).catch(error => logger.error('[SOCKET] Gagal mengirim status device awal:', error));

        socket.on('authenticate', (claimedUserId) => {
            if (claimedUserId && String(claimedUserId) !== String(socket.userId)) {
                logger.warn(`[SOCKET] Klaim userId tidak valid dari socket ${socket.id}. Disconnect paksa.`);
                socket.disconnect(true);
            }
        });

        socket.on('disconnect', () => {
            logger.info(`[SOCKET] Socket ${socket.id} terputus (userId: ${socket.userId})`);
            adminSockets.delete(socket.id);
            if (socket.userId) {
                const userSocketSet = userSockets.get(String(socket.userId));
                if (userSocketSet) {
                    userSocketSet.delete(socket.id);
                    if (userSocketSet.size === 0) {
                        userSockets.delete(String(socket.userId));
                    }
                }
            }
        });
    });
};

const getIo = () => {
    if (!io) throw new Error('Socket.io belum diinisialisasi!');
    return io;
};

const emitSocketEvent = (eventName, _data) => {
    logger.warn(`[SOCKET] Global broadcast "${eventName}" diblokir demi isolasi tenant.`);
};

const emitToUser = (userId, eventName, data) => {
    try {
        const key = String(userId);
        const socketIds = userSockets.get(key);
        logger.info(`[SOCKET] emitToUser: userId=${userId}, event=${eventName}, count=${socketIds?.size || 0}`);

        if (socketIds && socketIds.size > 0) {
            let sentCount = 0;
            for (const socketId of Array.from(socketIds)) {
                const socket = getIo().sockets.sockets.get(socketId);
                if (socket && socket.connected) {
                    socket.emit(eventName, data);
                    sentCount++;
                } else {
                    socketIds.delete(socketId);
                    logger.warn(`[SOCKET] Socket ${socketId} mati/terputus, dihapus dari userId ${userId}`);
                }
            }
            if (socketIds.size === 0) {
                userSockets.delete(key);
            }
            logger.info(`[SOCKET] ${sentCount} socket aktif menerima "${eventName}" untuk userId ${userId}`);
        } else {
            logger.warn(`[SOCKET] Tidak ada socket aktif untuk userId ${userId}`);
        }
    } catch (error) {
        logger.error(`Gagal emitToUser "${eventName}" ke userId ${userId}:`, error.message);
    }
};

const disconnectUserSockets = (userId) => {
    try {
        if (!io || !userId) return;
        const key = String(userId);
        const socketIds = userSockets.get(key);
        if (!socketIds) return;
        for (const socketId of Array.from(socketIds)) {
            const socket = getIo().sockets.sockets.get(socketId);
            if (socket) {
                socket.disconnect(true);
            }
        }
        userSockets.delete(key);
    } catch (error) {
        logger.error(`Gagal memutus socket userId ${userId}:`, error.message);
    }
};

const emitToAdmins = (eventName, data) => {
    try {
        if (!io || adminSockets.size === 0) return;
        for (const socketId of Array.from(adminSockets)) {
            const socket = io.sockets.sockets.get(socketId);
            if (socket && socket.connected) {
                socket.emit(eventName, data);
            } else {
                adminSockets.delete(socketId);
            }
        }
    } catch (error) {
        logger.error(`Gagal emitToAdmins "${eventName}":`, error.message);
    }
};

const getSocketStats = () => ({
    initialized: Boolean(io),
    connectedClients: io ? io.sockets.sockets.size : 0,
    activeUsers: userSockets.size,
});

module.exports = { initSocket, getIo, emitSocketEvent, emitToUser, emitToAdmins, disconnectUserSockets, getSocketStats };
