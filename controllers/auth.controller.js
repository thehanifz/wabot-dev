const bcrypt = require('bcryptjs');
const { User } = require('../models');
const { disconnectUserSockets } = require('../services/socket.service');
const logger = require('../config/logger');

// Hash dummy untuk menyamakan waktu komputasi saat email tidak terdaftar / Google-only
const DUMMY_BCRYPT_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8uX9aR4xS6rQ1s8P2tZ4fB7W5xG1bK';

const isPasswordLoginEnabled = () => process.env.ENABLE_PASSWORD_LOGIN === 'true';

// Halaman login
const getLoginPage = (req, res) => {
    const errorMessages = [...(res.locals.error || []), ...(res.locals.error_msg || [])];
    res.render('login', {
        error: errorMessages,
        passwordLoginEnabled: isPasswordLoginEnabled(),
    });
};

// Login email & password standar (aktif hanya saat ENABLE_PASSWORD_LOGIN=true)
const loginWithPassword = async (req, res, next) => {
    if (!isPasswordLoginEnabled()) {
        return res.status(404).send('Not Found');
    }

    const rawEmail = req.body?.email;
    const rawPassword = req.body?.password;

    if (
        typeof rawEmail !== 'string' ||
        typeof rawPassword !== 'string' ||
        !rawEmail.trim() ||
        !rawPassword ||
        rawEmail.length > 254 ||
        rawPassword.length > 200
    ) {
        req.flash('error_msg', 'Email atau password salah.');
        return res.redirect('/auth/login');
    }

    const email = rawEmail.trim().toLowerCase();

    try {
        const user = await User.findOne({ where: { email } });
        const hashToVerify = user && user.password ? user.password : DUMMY_BCRYPT_HASH;
        const isMatch = await bcrypt.compare(rawPassword, hashToVerify);

        if (!user || !user.password || !isMatch) {
            logger.warn(`[Auth] Percobaan login password gagal untuk ${email} dari IP ${req.ip}`);
            req.flash('error_msg', 'Email atau password salah.');
            return res.redirect('/auth/login');
        }

        return req.session.regenerate((sessionError) => {
            if (sessionError) return next(sessionError);
            return req.login(user, (loginError) => {
                if (loginError) return next(loginError);
                return req.session.save((saveError) => {
                    if (saveError) return next(saveError);
                    if (!user.hasAcceptedTerms) {
                        return res.redirect('/auth/terms/onboarding');
                    }
                    req.flash('success_msg', 'Login berhasil.');
                    return res.redirect('/dashboard');
                });
            });
        });
    } catch (err) {
        logger.error('[Auth.loginWithPassword]', err);
        return next(err);
    }
};

// Logout
const logout = (req, res, next) => {
    const userId = req.user?.id;
    req.logout((err) => {
        if (err) return next(err);
        if (userId) disconnectUserSockets(userId);
        req.session.destroy((destroyErr) => {
            res.clearCookie('connect.sid');
            if (destroyErr) return next(destroyErr);
            res.redirect('/auth/login');
        });
    });
};

// Terms publik dari landing page — tidak butuh auth
const getPublicTermsPage = (req, res) => {
    res.render('terms', { user: req.user || null });
};

// Terms onboarding — muncul sekali saat first login
const getOnboardingTermsPage = (req, res) => {
    // Kalau sudah accept, langsung ke dashboard
    if (req.user.hasAcceptedTerms) {
        return res.redirect('/dashboard');
    }
    res.render('terms-onboarding');
};

// Accept terms
const acceptTerms = async (req, res) => {
    try {
        await User.update({ hasAcceptedTerms: true }, { where: { id: req.user.id } });
        req.session.save((saveErr) => {
            if (saveErr) {
                req.flash('error_msg', 'Terjadi kesalahan sesi. Silakan coba lagi.');
                return res.redirect('/auth/terms/onboarding');
            }
            req.flash('success_msg', 'Selamat datang di WA-Bot!');
            res.redirect('/dashboard');
        });
    } catch (error) {
        req.flash('error_msg', 'Terjadi kesalahan. Silakan coba lagi.');
        res.redirect('/auth/terms/onboarding');
    }
};

module.exports = {
    getLoginPage,
    loginWithPassword,
    isPasswordLoginEnabled,
    logout,
    getPublicTermsPage,
    getOnboardingTermsPage,
    acceptTerms,
};
