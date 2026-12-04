const { WhatsAppAccount, User, OutgoingMessage, Message, AgentConfig } = require('../models');
const { Op } = require('sequelize');
const logger = require('../config/logger');
const BaileysService = require('../services/baileys.service');
const { resolveMany, composeMessageLabel, lookupLabel } = require('../services/contact-resolver');

const getDashboard = async (req, res) => {
    try {
        const user = await User.findByPk(req.user.id);
        const accounts = await WhatsAppAccount.findAll({
            where: { userId: req.user.id },
            include: [{
                model: AgentConfig,
                attributes: ['isEnabled', 'routingMode'],
                required: false,
            }],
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
            agentEnabled: Boolean(account.AgentConfig?.isEnabled),
            agentRoutingMode: account.AgentConfig?.routingMode || 'ai_only',
        }));

        const sessionLimit = user?.sessionLimit ?? 1;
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
        // Nama pengirim/penerima di-resolve seperti halaman Activity (sebelumnya
        // JID mentah). JID mentah tetap disimpan di `title` (tooltip).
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
            const previewOf = (m) => {
                if (m.content) {
                    const text = String(m.content);
                    return ` "${text.substring(0, 40)}${text.length > 40 ? '…' : ''}"`;
                }
                return m.mediaUrl ? ' [Media]' : '';
            };
            const feedItems = [
                ...recentOutgoing.map((m) => ({ kind: 'outgoing', row: m, createdAt: m.createdAt })),
                ...recentIncoming.map((m) => ({ kind: 'incoming', row: m, createdAt: m.createdAt })),
            ]
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
                .slice(0, 8);
            // Label mentah dulu (fallback bila resolver gagal — dashboard tidak boleh rusak).
            const toItem = (item, label, title) => {
                const m = item.row;
                const type = item.kind === 'incoming'
                    ? 'message_received'
                    : (m.status === 'failed' ? 'message_failed' : 'message_sent');
                const message = item.kind === 'incoming'
                    ? `Pesan masuk dari ${label}${previewOf(m)}`
                    : m.status === 'failed'
                        ? `Pesan gagal ke ${label}`
                        : m.status === 'pending'
                            ? `Pesan menunggu ke ${label}`
                            : `Pesan terkirim ke ${label}`;
                return { type, message, title: title || label, time: fmtTime(m.createdAt) };
            };
            recentActivity = feedItems.map((item) => {
                const raw = item.kind === 'incoming' ? (item.row.senderId || item.row.from) : item.row.recipient;
                return toItem(item, raw, raw);
            });
            try {
                const labelEntries = [];
                feedItems.forEach((item) => {
                    if (item.kind === 'incoming') {
                        const d = item.row;
                        if (d.groupId) labelEntries.push({ jid: d.groupId, accountId: d.accountId });
                        const senderKey = d.senderId || d.from;
                        if (senderKey) labelEntries.push({ jid: senderKey, accountId: d.accountId, senderName: d.senderName });
                    } else {
                        labelEntries.push({ jid: item.row.recipient, accountId: item.row.accountId });
                    }
                });
                const labels = await resolveMany(
                    labelEntries,
                    req.user.id,
                    (accountId) => BaileysService.getSocket(accountId),
                );
                recentActivity = feedItems.map((item) => {
                    if (item.kind === 'incoming') {
                        const { label, title } = composeMessageLabel(item.row, labels);
                        return toItem(item, label, title);
                    }
                    const resolved = lookupLabel(labels, item.row.accountId, item.row.recipient);
                    return toItem(item, resolved ? resolved.label : item.row.recipient, resolved ? resolved.title : item.row.recipient);
                });
            } catch (resolveErr) {
                logger.warn(`[dashboard] resolve nama aktivitas gagal, pakai JID mentah: ${resolveErr.message}`);
            }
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
