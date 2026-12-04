'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { disconnectAccountAsAdmin, toggleMedia, updateUserRole } = require('../controllers/admin.controller');
const { updateSessionLimit } = require('../controllers/user.controller');
const { resumeAgentSession } = require('../controllers/messagePages.controller');

const makeMockRes = () => {
  const out = {};
  return {
    out,
    status(c) {
      out.status = c;
      return this;
    },
    json(d) {
      out.json = d;
      return this;
    },
    redirect(target) {
      out.redirect = target;
      return this;
    },
  };
};

test('updateUserRole blocks invalid role, invalid userId, and self-demotion', async () => {
  const flashes = [];
  const makeReq = (params, body) => ({
    params,
    body,
    user: { id: 1, email: 'admin@example.com', role: 'admin' },
    get: () => '/admin/users',
    flash: (type, msg) => flashes.push({ type, msg }),
  });

  const resBadId = makeMockRes();
  await updateUserRole(makeReq({ userId: 'abc' }, { role: 'user' }), resBadId);
  assert.equal(resBadId.out.redirect, '/admin/users');
  assert.match(flashes[flashes.length - 1].msg, /ID pengguna tidak valid/i);

  const resBadRole = makeMockRes();
  await updateUserRole(makeReq({ userId: '2' }, { role: 'superadmin' }), resBadRole);
  assert.equal(resBadRole.out.redirect, '/admin/users');
  assert.match(flashes[flashes.length - 1].msg, /Role tidak valid/i);

  const resSelfDemote = makeMockRes();
  await updateUserRole(makeReq({ userId: '1' }, { role: 'user' }), resSelfDemote);
  assert.equal(resSelfDemote.out.redirect, '/admin/users');
  assert.match(flashes[flashes.length - 1].msg, /akun Anda sendiri/i);
});

test('disconnectAccountAsAdmin rejects non-numeric ID and preserves safe /admin/devices referer query', async () => {
  const makeReq = (accountId, referer) => ({
    params: { accountId },
    headers: { referer },
    user: { id: 1, email: 'admin@example.com' },
    flash: () => {},
  });

  const resDevices = makeMockRes();
  await disconnectAccountAsAdmin(
    makeReq('not-a-number', 'https://wa.thehanifz.my.id/admin/devices?status=connected&q=bot'),
    resDevices
  );
  assert.equal(resDevices.out.redirect, '/admin/devices?status=connected&q=bot');

  const resEvil = makeMockRes();
  await disconnectAccountAsAdmin(
    makeReq('not-a-number', 'https://evil.example.com/phish'),
    resEvil
  );
  assert.equal(resEvil.out.redirect, '/admin/devices');
});

test('admin & user inline endpoints return 400 JSON errors when Accept: application/json is set', async () => {
  const jsonHeaders = { accept: 'application/json' };

  const resToggle = makeMockRes();
  await toggleMedia({ params: { accountId: 'bad' }, headers: jsonHeaders, user: { id: 1 }, flash: () => {} }, resToggle);
  assert.equal(resToggle.out.status, 400);
  assert.equal(resToggle.out.json.ok, false);

  const resRole = makeMockRes();
  await updateUserRole({ params: { userId: '1' }, body: { role: 'user' }, headers: jsonHeaders, user: { id: 1 }, get: () => '/admin/users', flash: () => {} }, resRole);
  assert.equal(resRole.out.status, 400);
  assert.equal(resRole.out.json.ok, false);

  const resLimit = makeMockRes();
  await updateSessionLimit({ params: { userId: '2' }, body: { sessionLimit: 'abc' }, headers: jsonHeaders, user: { id: 1 }, get: () => '/admin/users', flash: () => {} }, resLimit);
  assert.equal(resLimit.out.status, 400);
  assert.equal(resLimit.out.json.ok, false);

  const resResume = makeMockRes();
  await resumeAgentSession({ body: { accountId: 'bad', remoteJid: '' }, headers: jsonHeaders, user: { id: 1, canUseAgent: true }, get: () => '/users/agents', flash: () => {} }, resResume, () => {});
  assert.equal(resResume.out.status, 400);
  assert.equal(resResume.out.json.ok, false);
});
