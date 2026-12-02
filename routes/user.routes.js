const express = require('express');
const router = express.Router();
const {
  getUserManagementPage,
  updateSessionLimit,
} = require('../controllers/user.controller');
const userPagesController = require('../controllers/userPages.controller');
const contactPagesController = require('../controllers/contactPages.controller');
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
router.get('/messages',    ensureAuthenticated, userPagesController.getMessages);
router.get('/activity',    ensureAuthenticated, userPagesController.getActivity);

// ─── Kontak (standarisasi nama pengirim/grup) ───────────────────────────────
router.get('/contacts',           ensureAuthenticated, contactPagesController.getContacts);
router.post('/contacts',          ensureAuthenticated, contactPagesController.createContact);
// PENTING: /contacts/refresh-names harus SEBELUM /contacts/:id
// agar Express tidak menginterpretasikan 'refresh-names' sebagai :id param
router.post('/contacts/refresh-names', ensureAuthenticated, contactPagesController.refreshContactNames);
router.post('/contacts/:id',      ensureAuthenticated, contactPagesController.updateContact);
router.post('/contacts/:id/delete', ensureAuthenticated, contactPagesController.deleteContact);

router.get('/profile',     ensureAuthenticated, userPagesController.getProfile);
router.post('/profile',    ensureAuthenticated, userPagesController.updateProfile);

module.exports = router;
