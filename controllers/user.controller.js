const { User, WhatsAppAccount } = require('../models');
const logger = require('../config/logger');
const { getSafeRedirectTarget } = require('../services/url-validator.service');
const { emitToAdmins } = require('../services/socket.service');

const expectsJson = (req) => Boolean(
    req.xhr || (req.headers?.accept && String(req.headers.accept).includes('application/json'))
);

const getUserManagementPage = async (req, res) => {
    try {
        const users = await User.findAll({
            include: [{
                model: WhatsAppAccount,
                attributes: ['id']
            }],
            order: [['createdAt', 'DESC']]
        });

        const currentUserRow = users.find((u) => u.id === req.user.id);
        const currentUserDeviceCount = currentUserRow?.WhatsAppAccounts?.length || 0;

        res.render('user-management', {
            user: req.user,
            users,
            currentUserDeviceCount,
            csrfToken: req.csrfToken(),
        });
    } catch (error) {
        logger.error('Error getting user management page:', error);
        req.flash('error_msg', 'Gagal memuat halaman manajemen pengguna.');
        res.redirect('/admin');
    }
};

const updateSessionLimit = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/admin/users');
    const isJson = expectsJson(req);
    try {
        const { userId } = req.params;
        if (!/^\d+$/.test(String(userId))) {
            if (isJson) return res.status(400).json({ ok: false, error: 'ID pengguna tidak valid.' });
            req.flash('error_msg', 'ID pengguna tidak valid.');
            return res.redirect(redirectTarget);
        }

        const rawLimit = String(req.body?.sessionLimit ?? '').trim();
        if (!/^\d+$/.test(rawLimit)) {
            if (isJson) return res.status(400).json({ ok: false, error: 'Batas sesi harus berupa angka bulat non-negatif.' });
            req.flash('error_msg', 'Batas sesi harus berupa angka bulat non-negatif.');
            return res.redirect(redirectTarget);
        }

        const limit = parseInt(rawLimit, 10);
        if (limit < 0 || limit > 10000) {
            if (isJson) return res.status(400).json({ ok: false, error: 'Batas sesi harus antara 0 hingga 10.000.' });
            req.flash('error_msg', 'Batas sesi harus antara 0 hingga 10.000.');
            return res.redirect(redirectTarget);
        }

        const userToUpdate = await User.findByPk(parseInt(userId, 10));
        if (userToUpdate) {
            await userToUpdate.update({ sessionLimit: limit });
            emitToAdmins('admin-user-updated', { userId: userToUpdate.id, sessionLimit: limit });
            const msg = `Batas sesi untuk ${userToUpdate.email} berhasil diubah menjadi ${limit}.`;
            if (isJson) return res.json({ ok: true, userId: userToUpdate.id, sessionLimit: limit, message: msg });
            req.flash('success_msg', msg);
        } else {
            if (isJson) return res.status(404).json({ ok: false, error: 'Pengguna tidak ditemukan.' });
            req.flash('error_msg', 'Pengguna tidak ditemukan.');
        }
    } catch (error) {
        logger.error('Error updating session limit:', error);
        if (isJson) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan saat memperbarui batas sesi.' });
        req.flash('error_msg', 'Terjadi kesalahan saat memperbarui batas sesi.');
    }
    return res.redirect(redirectTarget);
};


module.exports = {
    getUserManagementPage,
    updateSessionLimit,
};

