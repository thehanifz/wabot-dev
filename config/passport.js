const GoogleStrategy = require('passport-google-oauth20').Strategy;
const { User } = require('../models');
const logger = require('../config/logger');

module.exports = function (passport) {
    // === MODIFIKASI: Hanya aktifkan Google Auth jika Client ID tersedia ===
    if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_ID.length > 5) {
        
        logger.info('✅ Google Auth Enabled');
        
        passport.use(new GoogleStrategy({
            clientID: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            callbackURL: `${process.env.BASE_URL}/auth/google/callback`,
        },
        async (accessToken, refreshToken, profile, done) => {
            const adminEmails = (process.env.ADMIN_EMAILS || '')
                .split(',')
                .map(email => email.trim().toLowerCase())
                .filter(Boolean);

            const primaryEmailObj = Array.isArray(profile?.emails) ? profile.emails[0] : null;
            const userEmail = primaryEmailObj?.value ? String(primaryEmailObj.value).trim().toLowerCase() : '';
            const isEmailVerified = primaryEmailObj?.verified !== false && profile?._json?.email_verified !== false;

            if (!userEmail || !isEmailVerified) {
                logger.warn('[Google Auth] Login ditolak: email tidak tersedia atau belum terverifikasi.');
                return done(null, false, { message: 'Email Google tidak terverifikasi atau tidak tersedia.' });
            }

            try {
                let user = await User.findOne({ where: { googleId: profile.id } });
                const isAdmin = adminEmails.length > 0 && adminEmails.includes(userEmail);

                if (user) {
                    const updates = {};
                    if (profile.displayName && user.name !== profile.displayName) {
                        updates.name = profile.displayName;
                    }
                    if (isAdmin && user.role !== 'admin') {
                        updates.role = 'admin';
                        updates.sessionLimit = 999;
                    } else if (adminEmails.length > 0 && !isAdmin && user.role === 'admin') {
                        updates.role = 'user';
                        updates.sessionLimit = 1;
                    }
                    if (Object.keys(updates).length > 0) {
                        await user.update(updates);
                    }
                    return done(null, user);
                } else {
                    user = await User.create({
                        googleId: profile.id,
                        email: userEmail,
                        name: profile.displayName || null,
                        role: isAdmin ? 'admin' : 'user',
                        sessionLimit: isAdmin ? 999 : 1,
                    });

                    return done(null, user);
                }
            } catch (err) {
                logger.error('Error saat autentikasi Google:', err);
                return done(err, false);
            }
        }));

    } else {
        logger.warn('⚠️ Google Auth Disabled (Missing Client ID in .env)');
    }
    // ===================================================================

    passport.serializeUser((user, done) => {
        done(null, user.id);
    });

    passport.deserializeUser(async (id, done) => {
        try {
            const user = await User.findByPk(id);
            done(null, user);
        } catch (err) {
            done(err, null);
        }
    });
};