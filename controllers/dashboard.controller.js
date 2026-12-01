const { WhatsAppAccount, User, OutgoingMessage, Message } = require('../models');
const { Op } = require('sequelize');
const logger = require('../config/logger');

const getDashboard = async (req, res) => {
    try {
        const user = await User.findByPk(req.user.id);
        const accounts = await WhatsAppAccount.findAll({
            where: { userId: req.user.id },
            order: [['createdAt', 'ASC']],
        });

        const safeAccounts = accounts.map((account) => ({
            id: account.id,
            sessionId: account.sessionId,
            name: account.name,
            status: account.status || 'disconnected',
            lastConnectedAt: account.lastConnectedAt,
            allowMedia: account.allowMedia,
            maxFileSize: account.maxFileSize,
            allowedMimeTypes: account.allowedMimeTypes || [],
        }));

        const sessionLimit = user?.sessionLimit || 1;
        const currentAccountCount = safeAccounts.length;
        const accountIds = safeAccounts.map(a => a.id);

        // KPI: Hitung totalMessages & failedMessages hari ini
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);

        let totalMessages = 0;
        let failedMessages = 0;
        if (accountIds.length > 0) {
            totalMessages = await OutgoingMessage.count({
                where: {
                    accountId: { [Op.in]: accountIds },
                    status: 'sent',
                    createdAt: { [Op.gte]: todayStart },
                },
            });
            failedMessages = await OutgoingMessage.count({
                where: {
                    accountId: { [Op.in]: accountIds },
                    status: 'failed',
                    createdAt: { [Op.gte]: todayStart },
                },
            });
        }

        // KPI: Uptime server (B-06: ini uptime proses server, bukan device)
        const uptimeSec = process.uptime();
        const uptimeD = Math.floor(uptimeSec / 86400);
        const uptimeH = Math.floor((uptimeSec % 86400) / 3600);
        const uptimeM = Math.floor((uptimeSec % 3600) / 60);
        const uptime = uptimeD > 0 ? `${uptimeD}h ${uptimeH}j ${uptimeM}m` : `${uptimeH}j ${uptimeM}m`;

        // B-02: Aktivitas Terakhir — 8 item terbaru (pesan keluar + pesan masuk)
        let recentActivity = [];
        if (accountIds.length > 0) {
            const [recentOutgoing, recentIncoming] = await Promise.all([
                OutgoingMessage.findAll({
                    where: { accountId: { [Op.in]: accountIds } },
                    order: [['createdAt', 'DESC']],
                    limit: 8,
                }),
                Message.findAll({
                    where: { accountId: { [Op.in]: accountIds } },
                    order: [['createdAt', 'DESC']],
                    limit: 8,
                }),
            ]);
            const fmtTime = (d) => new Date(d).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
            recentActivity = [
                ...recentOutgoing.map((m) => ({
                    type: m.status === 'failed' ? 'message_failed' : 'message_sent',
                    message:
                        m.status === 'failed'
                            ? `Pesan gagal ke ${m.recipient}`
                            : m.status === 'pending'
                                ? `Pesan menunggu ke ${m.recipient}`
                                : `Pesan terkirim ke ${m.recipient}`,
                    time: fmtTime(m.createdAt),
                    createdAt: m.createdAt,
                })),
                ...recentIncoming.map((m) => {
                    const preview = m.content
                        ? ` "${String(m.content).substring(0, 40)}${String(m.content).length > 40 ? '…' : ''}"`
                        : m.mediaUrl
                            ? ' [Media]'
                            : '';
                    return {
                        type: 'message_received',
                        message: `Pesan masuk dari ${m.from}${preview}`,
                        time: fmtTime(m.createdAt),
                        createdAt: m.createdAt,
                    };
                }),
            ]
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
                .slice(0, 8)
                .map(({ type, message, time }) => ({ type, message, time }));
        }

        res.render('dashboard', {
            user: req.user,
            accounts: safeAccounts,
            sessions: safeAccounts, // alias untuk kpi-cards.ejs & device-table.ejs
            totalMessages,
            failedMessages,
            uptime,
            recentActivity,
            currentAccountCount,
            sessionLimit,
            canAddAccount: currentAccountCount < sessionLimit,
            adminContactInfo: process.env.ADMIN_CONTACT_INFO,
            csrfToken: req.csrfToken(),
            success_msg: req.flash('success_msg'),
            error_msg: req.flash('error_msg'),
        });
    } catch (error) {
        logger.error('Gagal memuat dashboard:', error);
        req.flash('error_msg', 'Terjadi kesalahan saat memuat dashboard.');
        res.redirect('/');
    }
};

module.exports = {
    getDashboard,
};
