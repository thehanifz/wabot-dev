const express = require('express');
const router = express.Router();
const {
  getUserManagementPage,
  updateSessionLimit,
} = require('../controllers/user.controller');
const userPagesController = require('../controllers/userPages.controller');
const contactPagesController = require('../controllers/contactPages.controller');
const messagePagesController = require('../controllers/messagePages.controller');
const { ensureAuthenticated, hasRole } = require('../middleware/auth.middleware');

// ─── Admin-only: user management ─────────────────────────────────────────────
router.get('/management', ensureAuthenticated, hasRole(['admin']), getUserManagementPage);
router.post('/update-limit/:userId', ensureAuthenticated, hasRole(['admin']), updateSessionLimit);

// ─── User pages ───────────────────────────────────────────────────────────────
// PENTING: /devices/new harus didefinisikan SEBELUM /devices/:id
// agar Express tidak menginterpretasikan 'new' sebagai :id param
router.get('/devices/new', ensureAuthenticated, userPagesController.getDevicesNew);
router.post('/devices',    ensureAuthenticated, userPagesController.createDevice);
router.get('/devices',     ensureAuthenticated, userPagesController.getDevices);
router.get('/messages',              ensureAuthenticated, messagePagesController.getMessages);
router.get('/messages/contacts',     ensureAuthenticated, messagePagesController.getDeviceContactsJson);
router.get('/messages/statuses',     ensureAuthenticated, messagePagesController.getMessageStatusesJson);
router.post('/messages/send',        ensureAuthenticated, messagePagesController.sendMessage);
router.post('/messages/:id/retry',   ensureAuthenticated, messagePagesController.retryMessage);
router.post('/messages/:id/cancel',  ensureAuthenticated, messagePagesController.cancelMessage);
router.get('/activity',              ensureAuthenticated, userPagesController.getActivity);

// ─── Kontak (sinkron otomatis per device) ────────────────────────────────────
router.get('/contacts',               ensureAuthenticated, contactPagesController.getContacts);
router.post('/contacts/refresh-names', ensureAuthenticated, contactPagesController.refreshContactNames);

router.get('/profile',     ensureAuthenticated, userPagesController.getProfile);

module.exports = router;
