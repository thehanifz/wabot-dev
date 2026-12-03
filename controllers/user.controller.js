const { User, WhatsAppAccount } = require('../models');
const { Op } = require('sequelize');
const logger = require('../config/logger');

const getUserManagementPage = async (req, res) => {
    try {
        const users = await User.findAll({
            where: {
                id: { [Op.ne]: req.user.id } 
            },
            include: [{
                model: WhatsAppAccount,
                attributes: ['id']
            }],
            order: [['createdAt', 'DESC']]
        });
        
        res.render('user-management', {
            user: req.user,
            users: users,
            csrfToken: req.csrfToken(),
            success_msg: req.flash('success_msg'),
            error_msg: req.flash('error_msg'),
        });
    } catch (error) {
        logger.error('Error getting user management page:', error);
        req.flash('error_msg', 'Gagal memuat halaman manajemen pengguna.');
        res.redirect('/admin');
    }
};

const { getSafeRedirectTarget } = require('../services/url-validator.service');

const updateSessionLimit = async (req, res) => {
    const redirectTarget = getSafeRedirectTarget(req.get('Referrer'), '/admin/users');
    try {
        const { userId } = req.params;
        if (!/^\d+$/.test(String(userId))) {
            req.flash('error_msg', 'ID pengguna tidak valid.');
            return res.redirect(redirectTarget);
        }

        const rawLimit = String(req.body?.sessionLimit ?? '').trim();
        if (!/^\d+$/.test(rawLimit)) {
            req.flash('error_msg', 'Batas sesi harus berupa angka bulat non-negatif.');
            return res.redirect(redirectTarget);
        }

        const limit = parseInt(rawLimit, 10);
        if (limit < 0 || limit > 10000) {
            req.flash('error_msg', 'Batas sesi harus antara 0 hingga 10.000.');
            return res.redirect(redirectTarget);
        }

        const userToUpdate = await User.findByPk(parseInt(userId, 10));
        if (userToUpdate) {
            await userToUpdate.update({ sessionLimit: limit });
            req.flash('success_msg', `Batas sesi untuk ${userToUpdate.email} berhasil diubah.`);
        } else {
            req.flash('error_msg', 'Pengguna tidak ditemukan.');
        }
    } catch (error) {
        logger.error('Error updating session limit:', error);
        req.flash('error_msg', 'Terjadi kesalahan saat memperbarui batas sesi.');
    }
    res.redirect(redirectTarget);
};


module.exports = {
    getUserManagementPage,
    updateSessionLimit,
};

