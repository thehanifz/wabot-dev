'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const models = require('../models');
const docsController = require('../controllers/docs.controller');

test('PANDUAN-PENGGUNA.md tidak lagi memuat sessionId statik user dan renderGuide memakai placeholder', () => {
    const md = fs.readFileSync(path.join(__dirname, '..', 'docs', 'PANDUAN-PENGGUNA.md'), 'utf8');
    assert.equal(md.includes('2510DE15'), false);
    assert.equal(md.includes('SESSION_ID_PERANGKAT'), true);

    const { html } = docsController.renderGuide();
    assert.equal(html.includes('2510DE15'), false);
    assert.equal(html.includes('SESSION_ID_PERANGKAT'), true);
});

test('selectUserDevice hanya memilih device milik user dan fallback ke device pertama (anti-IDOR)', () => {
    const devices = [
        { id: 2, name: 'Device A', sessionId: 'AAAA1111', status: 'connected' },
        { id: 6, name: 'Device B', sessionId: 'BBBB2222', status: 'disconnected' },
    ];
    assert.equal(docsController.selectUserDevice(devices, '6').sessionId, 'BBBB2222');
    assert.equal(docsController.selectUserDevice(devices, '999').sessionId, 'AAAA1111');
    assert.equal(docsController.selectUserDevice([], '2'), null);
});

test('applyDeviceSession melakukan substitusi per-request dan meng-escape HTML', () => {
    const base = '{"sessionId": "SESSION_ID_PERANGKAT"}';
    assert.equal(docsController.applyDeviceSession(base, null), '{"sessionId": "SESSION_ID_PERANGKAT"}');
    assert.equal(
        docsController.applyDeviceSession(base, { sessionId: 'ABCD1234' }),
        '{"sessionId": "ABCD1234"}'
    );
    assert.equal(
        docsController.applyDeviceSession(base, { sessionId: '<script>' }),
        '{"sessionId": "&lt;script&gt;"}'
    );
});

test('getPanduan mengisolasi sessionId antar pengunjung anonim dan user login tanpa mencemari cache', async () => {
    const origFindAll = models.WhatsAppAccount.findAll;
    models.WhatsAppAccount.findAll = async ({ where }) => {
        if (where.userId === 10) {
            return [{ id: 1, name: 'Dev 10', sessionId: 'USER10AA', status: 'connected' }];
        }
        return [];
    };

    try {
        let renderedAnon = null;
        await docsController.getPanduan(
            { user: null, query: {} },
            {
                render: (_view, data) => { renderedAnon = data; },
                status: () => ({ send: () => {} }),
            }
        );
        assert.equal(renderedAnon.selectedDevice, null);
        assert.equal(renderedAnon.contentHtml.includes('SESSION_ID_PERANGKAT'), true);
        assert.equal(renderedAnon.contentHtml.includes('USER10AA'), false);

        let renderedUser = null;
        await docsController.getPanduan(
            { user: { id: 10 }, query: {} },
            {
                render: (_view, data) => { renderedUser = data; },
                status: () => ({ send: () => {} }),
            }
        );
        assert.equal(renderedUser.selectedDevice.sessionId, 'USER10AA');
        assert.equal(renderedUser.contentHtml.includes('USER10AA'), true);
        assert.equal(renderedUser.contentHtml.includes('SESSION_ID_PERANGKAT'), false);

        // Pastikan request anonim berikutnya tetap tidak melihat USER10AA
        let renderedAnonAfter = null;
        await docsController.getPanduan(
            { user: null, query: {} },
            {
                render: (_view, data) => { renderedAnonAfter = data; },
                status: () => ({ send: () => {} }),
            }
        );
        assert.equal(renderedAnonAfter.contentHtml.includes('USER10AA'), false);
        assert.equal(renderedAnonAfter.contentHtml.includes('SESSION_ID_PERANGKAT'), true);
    } finally {
        models.WhatsAppAccount.findAll = origFindAll;
    }
});
