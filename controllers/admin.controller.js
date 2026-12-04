const { WhatsAppAccount, User, OutgoingMessage, Message, sequelize } = require('../models');
const BaileysService = require('../services/baileys.service');
const { getSocketStats, emitToAdmins } = require('../services/socket.service');
const { getSetting } = require('../services/setting.service');
const logger = require('../config/logger');
const { getSafeRedirectTarget } = require('../services/url-validator.service');
const { Op } = require('sequelize');

const expectsJson = (req) => Boolean(
    req.xhr || (req.headers?.accept && String(req.headers.accept).includes('application/json'))
);

const ALLOWED_ADMIN_PATHS = new Set(['/admin', '/admin/devices']);
const ALLOWED_QUERY_KEYS = ['user', 'userId', 'status', 'q', 'page'];

// H-01 FIX: Helper redirect aman — jaga path asal (/admin atau /admin/devices) beserta query filter yang diizinkan.
const getSafeAdminRedirectTarget = (req, defaultPath = '/admin/devices') => {
    const fallback = ALLOWED_ADMIN_PATHS.has(defaultPath) ? defaultPath : '/admin';
    const referer = req.headers.referer;

    if (!referer) {
        return fallback;
    }

    try {
        const refererUrl = new URL(referer, 'http://localhost');
        if (!ALLOWED_ADMIN_PATHS.has(refererUrl.pathname)) {
            return fallback;
        }

        const safeParams = new URLSearchParams();
        for (const key of ALLOWED_QUERY_KEYS) {
            const val = refererUrl.searchParams.get(key);
            if (val) safeParams.set(key, val);
        }

        const query = safeParams.toString();
        return query ? `${refererUrl.pathname}?${query}` : refererUrl.pathname;
    } catch (error) {
        logger.warn('[Admin] Referer header tidak valid, gunakan redirect default.', { referer });
        return fallback;
    }
};

const getSafeAgentProcessManager = () => {
    try {
        return require('../services/agent/agent-process.manager');
    } catch (_) {
        return null;
    }
};

const formatRelativeTime = (dateVal) => {
    if (!dateVal) return '—';
    return new Date(dateVal).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
};

const getAdminDashboardPage = async (req, res) => {
    try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);

        const [
            totalUsers,
            totalDevices,
            totalSessions,
            pendingJobs,
            failedJobs,
            recentUsers,
            recentOutgoing,
            recentIncoming,
            dbCheckResult,
        ] = await Promise.all([
            User.count(),
            WhatsAppAccount.count({ where: { userId: { [Op.ne]: null } } }),
            WhatsAppAccount.count({ where: { status: 'connected' } }),
            OutgoingMessage.count({ where: { status: 'pending' } }),
            OutgoingMessage.count({ where: { status: 'failed', createdAt: { [Op.gte]: todayStart } } }),
            User.findAll({
                order: [['createdAt', 'DESC']],
                limit: 5,
                attributes: ['id', 'name', 'email', 'role', 'createdAt']
            }),
            OutgoingMessage.findAll({
                include: [{ model: WhatsAppAccount, attributes: ['name'], include: [{ model: User, attributes: ['name', 'email'] }] }],
                order: [['createdAt', 'DESC']],
                limit: 6,
            }),
            Message.findAll({
                include: [{ model: WhatsAppAccount, attributes: ['name'], include: [{ model: User, attributes: ['name', 'email'] }] }],
                order: [['createdAt', 'DESC']],
                limit: 6,
            }),
            sequelize.authenticate().then(() => true).catch(() => false),
        ]);

        const uptimeSec = process.uptime();
        const uptimeH = Math.floor(uptimeSec / 3600);
        const uptimeM = Math.floor((uptimeSec % 3600) / 60);
        const systemUptime = `${uptimeH}j ${uptimeM}m`;

        const socketStats = getSocketStats();
        const activeBaileysSockets = BaileysService.getActiveSessionCount();
        const agentMgr = getSafeAgentProcessManager();
        const agentProcs = agentMgr && typeof agentMgr.getStatusSnapshot === 'function'
            ? agentMgr.getStatusSnapshot()
            : [];
        const agentEnabled = Boolean(getSetting('agent_global_enabled', true));
        const agentMaxConc = Number(getSetting('agent_max_concurrent_processes', 5)) || 5;

        const healthChecks = [
            {
                label: 'Database PostgreSQL',
                status: dbCheckResult ? 'ok' : 'error',
                detail: dbCheckResult ? 'Terhubung' : 'Koneksi gagal',
            },
            {
                label: 'Antrean Pesan Worker',
                status: failedJobs > 10 || pendingJobs > 100 ? 'warn' : 'ok',
                detail: `${pendingJobs} antre · ${failedJobs} gagal hari ini`,
            },
            {
                label: 'Socket.IO Realtime',
                status: socketStats.initialized ? 'ok' : 'warn',
                detail: socketStats.initialized ? `${socketStats.connectedClients} klien terhubung` : 'Belum aktif',
            },
            {
                label: 'Sesi Baileys WhatsApp',
                status: totalSessions > 0 && activeBaileysSockets === 0 ? 'warn' : 'ok',
                detail: `${activeBaileysSockets} socket terbuka / ${totalSessions} connected`,
            },
            {
                label: 'AI Agent Pool',
                status: !agentEnabled ? 'warn' : (agentProcs.length >= agentMaxConc ? 'warn' : 'ok'),
                detail: agentEnabled ? `${agentProcs.length} / ${agentMaxConc} proses aktif` : 'Dinonaktifkan global',
            },
        ];

        const auditLogs = [
            ...recentOutgoing.map((m) => {
                const owner = m.WhatsAppAccount?.User?.name || m.WhatsAppAccount?.User?.email || 'Sistem';
                const deviceName = m.WhatsAppAccount?.name || '-';
                const verb = m.status === 'failed'
                    ? `Gagal kirim ke ${m.recipient}`
                    : (m.status === 'pending' ? `Antre kirim ke ${m.recipient}` : `Kirim pesan ke ${m.recipient}`);
                return {
                    user: owner,
                    action: `${verb} (${deviceName})`,
                    status: m.status,
                    time: formatRelativeTime(m.createdAt),
                    ts: new Date(m.createdAt).getTime(),
                };
            }),
            ...recentIncoming.map((m) => {
                const owner = m.WhatsAppAccount?.User?.name || m.WhatsAppAccount?.User?.email || 'Sistem';
                const deviceName = m.WhatsAppAccount?.name || '-';
                const actor = m.direction === 'outgoing' ? `Balasan ke ${m.to || '-'}` : `Pesan masuk dari ${m.from || '-'}`;
                return {
                    user: owner,
                    action: `${actor} (${deviceName})`,
                    status: m.direction === 'outgoing' ? (m.status || 'sent') : 'received',
                    time: formatRelativeTime(m.createdAt),
                    ts: new Date(m.createdAt).getTime(),
                };
            }),
        ]
            .sort((a, b) => b.ts - a.ts)
            .slice(0, 6);

        res.render('admin-dashboard', {
            user: req.user,
            totalUsers,
            totalDevices,
            totalSessions,
            pendingJobs,
            failedJobs,
            systemUptime,
            recentUsers,
            healthChecks,
            auditLogs,
            csrfToken: req.csrfToken(),
        });
    } catch (error) {
        logger.error('Gagal memuat halaman admin panel:', error);
        req.flash('error_msg', 'Terjadi kesalahan saat memuat panel admin.');
        res.redirect('/dashboard');
    }
};

const disconnectAccountAsAdmin = async (req, res) => {
    const { accountId } = req.params;
    const isJson = expectsJson(req);
    try {
        if (!/^\d+$/.test(String(accountId))) {
            if (isJson) return res.status(400).json({ ok: false, error: 'ID perangkat tidak valid.' });
            req.flash('error_msg', 'ID perangkat tidak valid.');
            return res.redirect(getSafeAdminRedirectTarget(req));
        }
        const parsedId = parseInt(accountId, 10);
        const account = await WhatsAppAccount.findByPk(parsedId);
        if (!account) {
            if (isJson) return res.status(404).json({ ok: false, error: 'Perangkat tidak ditemukan.' });
            req.flash('error_msg', 'Perangkat tidak ditemukan.');
        } else {
            await BaileysService.disconnect(parsedId);
            logger.info(`[Admin] ${req.user.email} memutus koneksi perangkat ${account.sessionId} (${account.name}).`);
            emitToAdmins('admin-device-updated', { accountId: parsedId, status: 'disconnected' });
            const msg = `Koneksi perangkat "${account.name}" berhasil diputus.`;
            if (isJson) return res.json({ ok: true, accountId: parsedId, status: 'disconnected', message: msg });
            req.flash('success_msg', msg);
        }
    } catch (error) {
        logger.error(`Gagal memutus sesi ${accountId} oleh admin:`, error);
        if (isJson) return res.status(500).json({ ok: false, error: 'Gagal memutus koneksi perangkat.' });
        req.flash('error_msg', 'Gagal memutus koneksi perangkat.');
    }
    return res.redirect(getSafeAdminRedirectTarget(req));
};

const deleteAccountAsAdmin = async (req, res) => {
    const { accountId } = req.params;
    const isJson = expectsJson(req);
    try {
        if (!/^\d+$/.test(String(accountId))) {
            if (isJson) return res.status(400).json({ ok: false, error: 'ID sesi tidak valid.' });
            req.flash('error_msg', 'ID sesi tidak valid.');
            return res.redirect(getSafeAdminRedirectTarget(req));
        }
        const parsedId = parseInt(accountId, 10);
        const account = await WhatsAppAccount.findOne({ where: { id: parsedId } });
        if (account) {
            await BaileysService.disconnect(parsedId);
            await account.destroy();
            emitToAdmins('admin-device-deleted', { accountId: parsedId });
            const msg = `Perangkat "${account.name}" berhasil dihapus oleh admin.`;
            if (isJson) return res.json({ ok: true, accountId: parsedId, message: msg });
            req.flash('success_msg', msg);
        } else {
            if (isJson) return res.status(404).json({ ok: false, error: 'Sesi tidak ditemukan.' });
            req.flash('error_msg', 'Sesi tidak ditemukan.');
        }
    } catch (error) {
        logger.error(`Gagal menghapus sesi ${accountId} oleh admin:`, error);
        if (isJson) return res.status(500).json({ ok: false, error: 'Gagal menghapus sesi.' });
        req.flash('error_msg', 'Gagal menghapus sesi.');
    }
    return res.redirect(getSafeAdminRedirectTarget(req));
};

const toggleMedia = async (req, res) => {
    const { accountId } = req.params;
    const isJson = expectsJson(req);
    try {
        if (!/^\d+$/.test(String(accountId))) {
            if (isJson) return res.status(400).json({ ok: false, error: 'ID sesi tidak valid.' });
            req.flash('error_msg', 'ID sesi tidak valid.');
            return res.redirect(getSafeAdminRedirectTarget(req));
        }
        const account = await WhatsAppAccount.findByPk(parseInt(accountId, 10));
        if (account) {
            const newStatus = !account.allowMedia;
            await account.update({ allowMedia: newStatus });
            logger.info(`Admin ${req.user.email} mengubah status allowMedia untuk sesi ${account.sessionId} menjadi ${newStatus}`);
            emitToAdmins('admin-device-updated', { accountId: account.id, allowMedia: newStatus });
            const msg = `Izin media untuk perangkat "${account.name}" diubah menjadi ${newStatus ? 'Aktif' : 'Nonaktif'}.`;
            if (isJson) return res.json({ ok: true, accountId: account.id, allowMedia: newStatus, message: msg });
            req.flash('success_msg', msg);
        } else {
            if (isJson) return res.status(404).json({ ok: false, error: 'Sesi tidak ditemukan.' });
            req.flash('error_msg', 'Sesi tidak ditemukan.');
        }
    } catch (error) {
        logger.error('Gagal mengubah status media:', error);
        if (isJson) return res.status(500).json({ ok: false, error: 'Gagal mengubah izin media.' });
        req.flash('error_msg', 'Gagal mengubah izin media.');
    }
    return res.redirect(getSafeAdminRedirectTarget(req));
};

const updateUserRole = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/admin/users');
    const isJson = expectsJson(req);
    try {
        const { userId } = req.params;
        if (!/^\d+$/.test(String(userId))) {
            if (isJson) return res.status(400).json({ ok: false, error: 'ID pengguna tidak valid.' });
            req.flash('error_msg', 'ID pengguna tidak valid.');
            return res.redirect(redirectTarget);
        }

        const parsedUserId = parseInt(userId, 10);
        const targetRole = String(req.body?.role || '').trim();
        if (!['user', 'admin'].includes(targetRole)) {
            if (isJson) return res.status(400).json({ ok: false, error: 'Role tidak valid.' });
            req.flash('error_msg', 'Role tidak valid.');
            return res.redirect(redirectTarget);
        }

        if (parsedUserId === req.user.id && targetRole !== 'admin') {
            const msg = 'Anda tidak dapat menurunkan role akun Anda sendiri.';
            if (isJson) return res.status(400).json({ ok: false, error: msg });
            req.flash('error_msg', msg);
            return res.redirect(redirectTarget);
        }

        const targetUser = await User.findByPk(parsedUserId);
        if (!targetUser) {
            if (isJson) return res.status(404).json({ ok: false, error: 'Pengguna tidak ditemukan.' });
            req.flash('error_msg', 'Pengguna tidak ditemukan.');
            return res.redirect(redirectTarget);
        }

        if (targetUser.role === 'admin' && targetRole === 'user') {
            const adminCount = await User.count({ where: { role: 'admin' } });
            if (adminCount <= 1) {
                const msg = 'Minimal harus ada 1 akun admin di sistem.';
                if (isJson) return res.status(400).json({ ok: false, error: msg });
                req.flash('error_msg', msg);
                return res.redirect(redirectTarget);
            }
        }

        await targetUser.update({ role: targetRole });
        logger.info(`[Admin] ${req.user.email} mengubah role user=${targetUser.email} menjadi ${targetRole}`);
        emitToAdmins('admin-user-updated', { userId: targetUser.id, role: targetRole });
        const msg = `Role untuk ${targetUser.email} berhasil diubah menjadi ${targetRole}.`;
        if (isJson) return res.json({ ok: true, userId: targetUser.id, role: targetRole, message: msg });
        req.flash('success_msg', msg);
    } catch (error) {
        logger.error('Gagal memperbarui role pengguna:', error);
        if (isJson) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan saat memperbarui role pengguna.' });
        req.flash('error_msg', 'Terjadi kesalahan saat memperbarui role pengguna.');
    }
    return res.redirect(redirectTarget);
};

const updateUserAgentAccess = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/admin/users');
    const isJson = expectsJson(req);
    try {
        const { userId } = req.params;
        if (!/^\d+$/.test(String(userId))) {
            if (isJson) return res.status(400).json({ ok: false, error: 'ID pengguna tidak valid.' });
            req.flash('error_msg', 'ID pengguna tidak valid.');
            return res.redirect(redirectTarget);
        }

        const targetUser = await User.findByPk(parseInt(userId, 10));
        if (!targetUser) {
            if (isJson) return res.status(404).json({ ok: false, error: 'Pengguna tidak ditemukan.' });
            req.flash('error_msg', 'Pengguna tidak ditemukan.');
            return res.redirect(redirectTarget);
        }

        const canUseAgent = req.body?.canUseAgent === 'true' || req.body?.canUseAgent === 'on' || req.body?.canUseAgent === true;
        const rawLimit = String(req.body?.agentDailyLimit ?? targetUser.agentDailyLimit ?? 100).trim();
        if (!/^\d+$/.test(rawLimit)) {
            const msg = 'Limit harian AI Agent harus berupa angka bulat non-negatif.';
            if (isJson) return res.status(400).json({ ok: false, error: msg });
            req.flash('error_msg', msg);
            return res.redirect(redirectTarget);
        }
        const agentDailyLimit = Math.min(Math.max(parseInt(rawLimit, 10), 0), 100000);

        await targetUser.update({
            canUseAgent,
            agentDailyLimit,
        });

        // FR-01 Instant Revocation: matikan seluruh proses agy acp aktif milik user saat izin dicabut
        if (!canUseAgent) {
            const mgr = getSafeAgentProcessManager();
            if (mgr && typeof mgr.killByUserId === 'function') {
                await mgr.killByUserId(targetUser.id);
            }
        }

        logger.info(`[Admin] ${req.user.email} mengubah izin AI Agent user=${targetUser.email}: canUseAgent=${canUseAgent}, dailyLimit=${agentDailyLimit}`);
        emitToAdmins('admin-user-updated', {
            userId: targetUser.id,
            canUseAgent,
            agentDailyLimit,
            agentDailyUsed: targetUser.agentDailyUsed || 0,
        });
        const msg = `Izin AI Agent untuk ${targetUser.email} diperbarui (${canUseAgent ? 'Aktif' : 'Nonaktif'}, limit ${agentDailyLimit}/hari).`;
        if (isJson) {
            return res.json({
                ok: true,
                userId: targetUser.id,
                canUseAgent,
                agentDailyLimit,
                agentDailyUsed: targetUser.agentDailyUsed || 0,
                message: msg,
            });
        }
        req.flash('success_msg', msg);
    } catch (error) {
        logger.error('Gagal memperbarui izin AI Agent user:', error);
        if (isJson) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan saat memperbarui izin AI Agent.' });
        req.flash('error_msg', 'Terjadi kesalahan saat memperbarui izin AI Agent.');
    }
    return res.redirect(redirectTarget);
};

module.exports = {
    getAdminDashboardPage,
    disconnectAccountAsAdmin,
    deleteAccountAsAdmin,
    toggleMedia,
    updateUserRole,
    updateUserAgentAccess,
};
