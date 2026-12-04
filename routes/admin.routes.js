const express = require('express');
const router = express.Router();
const { ensureAuthenticated, hasRole } = require('../middleware/auth.middleware');
const {
  getAdminDashboardPage,
  disconnectAccountAsAdmin,
  deleteAccountAsAdmin,
  toggleMedia,
  updateUserRole,
  updateUserAgentAccess,
} = require('../controllers/admin.controller');
const adminPagesController = require('../controllers/adminPages.controller');
const { getUserManagementPage, updateSessionLimit } = require('../controllers/user.controller');

// ─── Admin dashboard & account controls ───────────────────────────────────────
router.get('/', ensureAuthenticated, hasRole(['admin']), getAdminDashboardPage);
router.post('/accounts/disconnect/:accountId', ensureAuthenticated, hasRole(['admin']), disconnectAccountAsAdmin);
router.post('/accounts/delete/:accountId',     ensureAuthenticated, hasRole(['admin']), deleteAccountAsAdmin);
router.post('/accounts/toggle-media/:accountId', ensureAuthenticated, hasRole(['admin']), toggleMedia);

// ─── Admin pages ──────────────────────────────────────────────────────────────
router.get('/devices',          ensureAuthenticated, hasRole(['admin']), adminPagesController.getDevices);
router.get('/logs',             ensureAuthenticated, hasRole(['admin']), adminPagesController.getLogs);
router.get('/settings',         ensureAuthenticated, hasRole(['admin']), adminPagesController.getSettings);
router.post('/settings',        ensureAuthenticated, hasRole(['admin']), adminPagesController.updateSettings);

// ─── Admin user management ────────────────────────────────────────────────────
router.get('/users',                          ensureAuthenticated, hasRole(['admin']), getUserManagementPage);
router.post('/users/update-limit/:userId',    ensureAuthenticated, hasRole(['admin']), updateSessionLimit);
router.post('/users/update-role/:userId',     ensureAuthenticated, hasRole(['admin']), updateUserRole);
router.post('/users/update-agent/:userId',    ensureAuthenticated, hasRole(['admin']), updateUserAgentAccess);

module.exports = router;
