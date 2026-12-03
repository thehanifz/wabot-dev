'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { labelKey, lookupLabel, composeMessageLabel } = require('../services/contact-resolver');

test('lookupLabel and composeMessageLabel isolate contacts per accountId', () => {
    const labels = new Map([
        [labelKey(2, '628111@s.whatsapp.net'), { label: 'Budi (Dev A)', title: 'Budi A' }],
        [labelKey(6, '628111@s.whatsapp.net'), { label: 'Budi (Dev B)', title: 'Budi B' }],
    ]);

    assert.equal(lookupLabel(labels, 2, '628111@s.whatsapp.net').label, 'Budi (Dev A)');
    assert.equal(lookupLabel(labels, 6, '628111@s.whatsapp.net').label, 'Budi (Dev B)');

    const msgDevA = { accountId: 2, from: '628111@s.whatsapp.net' };
    const msgDevB = { accountId: 6, from: '628111@s.whatsapp.net' };
    assert.equal(composeMessageLabel(msgDevA, labels).label, 'Budi (Dev A)');
    assert.equal(composeMessageLabel(msgDevB, labels).label, 'Budi (Dev B)');
});
