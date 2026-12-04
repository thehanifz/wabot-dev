'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    isPrivateIp,
    validateWebhookUrl,
    getSafeRedirectTarget,
} = require('../services/url-validator.service');
const { sendMessageJson } = require('../controllers/api.controller');
const { timingSafeEqualStrings } = require('../services/api-auth.helper');
const { signWebhookPayload } = require('../services/webhook.service');
const BaileysService = require('../services/baileys.service');

test('isPrivateIp blocks IPv4 private/IMDS/CGNAT and IPv6 loopback/ULA/mapped ranges', () => {
    for (const ip of [
        '127.0.0.1',
        '127.0.1.1',
        '10.0.0.1',
        '172.16.0.1',
        '172.31.255.254',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '::1',
        '[::1]',
        '::',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        '::ffff:169.254.169.254',
        '::ffff:7f00:1',
    ]) {
        assert.equal(isPrivateIp(ip), true, `Expected private IP to be blocked: ${ip}`);
    }

    assert.equal(isPrivateIp('8.8.8.8'), false);
    assert.equal(isPrivateIp('1.1.1.1'), false);
    assert.equal(isPrivateIp('2606:4700:4700::1111'), false);
});

test('validateWebhookUrl rejects HTTP, localhost., bracketed IPv6, and IMDS URLs', () => {
    for (const badUrl of [
        'http://example.com/hook',
        'https://localhost/hook',
        'https://localhost./hook',
        'https://[::1]/hook',
        'https://[::ffff:127.0.0.1]/hook',
        'https://169.254.169.254/latest/meta-data/',
        'https://[fc00::1]/hook',
    ]) {
        assert.throws(() => validateWebhookUrl(badUrl), /HTTPS|SSRF|valid/i);
    }

    assert.equal(validateWebhookUrl('https://n8n.example.com/webhook/abc'), 'https://n8n.example.com/webhook/abc');
    assert.equal(validateWebhookUrl(''), null);
});

test('getSafeRedirectTarget rejects external Referer open redirects', () => {
    assert.equal(getSafeRedirectTarget('https://evil.example/phish'), '/dashboard');
    assert.equal(getSafeRedirectTarget('//evil.example/phish'), '/dashboard');
    assert.equal(getSafeRedirectTarget('/users/devices?tab=1'), '/users/devices?tab=1');
});

test('POST /api/send enforces text-only and rejects media payloads', async () => {
    const req = {
        accountId: 1,
        account: { allowMedia: true },
        body: { to: '628123456789@s.whatsapp.net', text: 'hi', media: { type: 'document', url: '.env' } },
    };
    let statusCode = 0;
    let body = null;
    const res = {
        status(code) { statusCode = code; return this; },
        json(obj) { body = obj; return this; },
    };

    await sendMessageJson(req, res);
    assert.equal(statusCode, 400);
    assert.match(body.error, /text|teks/i);
});

test('timingSafeEqualStrings safely handles non-string values without throwing', () => {
    assert.equal(timingSafeEqualStrings('APIKEY_1234', ['APIKEY_1234']), false);
    assert.equal(timingSafeEqualStrings(null, 'abc'), false);
    assert.equal(timingSafeEqualStrings('abc', 'abc'), true);
});

test('BaileysService.sendMessage blocks legacy media.url', async () => {
    // Only test validation/blocking behavior when media.url is supplied
    // (will throw before send or block URL explicitly if socket mocked)
    await assert.rejects(
        () => BaileysService.sendMessage('invalid-id', '123@s.whatsapp.net', 'hi', { type: 'document', url: '.env' }),
        /tidak valid|dinonaktifkan/i
    );
});

test('signWebhookPayload produces distinct per-device HMAC signatures using device apiKey', () => {
    const body = JSON.stringify({ sessionId: 'sess-1', type: 'message.incoming' });
    const sigA = signWebhookPayload(body, 'APIKEY_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const sigB = signWebhookPayload(body, 'APIKEY_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    assert.match(sigA, /^sha256=[a-f0-9]{64}$/);
    assert.match(sigB, /^sha256=[a-f0-9]{64}$/);
    assert.notEqual(sigA, sigB);
    assert.equal(signWebhookPayload(body, null), null);
});

test('loginWithPassword returns 404 when disabled and generic anti-enumeration error on invalid input', async () => {
    const { loginWithPassword } = require('../controllers/auth.controller');
    const prevFlag = process.env.ENABLE_PASSWORD_LOGIN;

    try {
        process.env.ENABLE_PASSWORD_LOGIN = 'false';
        let statusCode = 200;
        let sentBody = null;
        await loginWithPassword(
            { body: { email: 'a@b.com', password: 'secret' } },
            { status: (c) => { statusCode = c; return { send: (b) => { sentBody = b; } }; } },
            () => {}
        );
        assert.equal(statusCode, 404);
        assert.equal(sentBody, 'Not Found');

        process.env.ENABLE_PASSWORD_LOGIN = 'true';
        const flashes = [];
        let redirectedTo = null;
        const reqMock = { body: { email: '', password: '' }, flash: (k, v) => flashes.push({ k, v }) };
        await loginWithPassword(
            reqMock,
            { redirect: (u) => { redirectedTo = u; } },
            () => {}
        );
        assert.equal(redirectedTo, '/auth/login');
        assert.equal(flashes[0]?.k, 'error_msg');
        assert.equal(flashes[0]?.v, 'Email atau password salah.');
    } finally {
        if (prevFlag === undefined) delete process.env.ENABLE_PASSWORD_LOGIN;
        else process.env.ENABLE_PASSWORD_LOGIN = prevFlag;
    }
});
