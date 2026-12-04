'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeRecipientToJid,
  parseRecipientsInput,
  applyNameTemplate
} = require('../services/recipient.helper');

const {
  detectMimeFromMagicBytes,
  validateUploadedMediaForAccount
} = require('../services/media-upload.helper');

// ─── recipient.helper tests ───────────────────────────────────────────────────

test('normalizeRecipientToJid normalizes local, +62, JID, LID, and rejects invalid', () => {
  assert.equal(normalizeRecipientToJid('0812-3456-7890'), '6281234567890@s.whatsapp.net');
  assert.equal(normalizeRecipientToJid('+62 812 3456 7890'), '6281234567890@s.whatsapp.net');
  assert.equal(normalizeRecipientToJid('6281234567890@s.whatsapp.net'), '6281234567890@s.whatsapp.net');
  assert.equal(normalizeRecipientToJid('12345678901234@lid'), '12345678901234@lid');
  assert.equal(normalizeRecipientToJid('120363000111222333@g.us'), '120363000111222333@g.us');
  assert.equal(normalizeRecipientToJid('abc'), null);
  assert.equal(normalizeRecipientToJid('123'), null);
});

test('parseRecipientsInput deduplicates, tracks invalid entries and overflow', () => {
  const result = parseRecipientsInput({
    selectedJids: ['6281111111111@s.whatsapp.net'],
    rawManualInput: '081111111111, +6282222222222\ninvalid-entry; 6283333333333\n6284444444444',
    max: 3
  });

  assert.deepEqual(result.validJids, [
    '6281111111111@s.whatsapp.net',
    '6282222222222@s.whatsapp.net',
    '6283333333333@s.whatsapp.net'
  ]);
  assert.deepEqual(result.invalidEntries, ['invalid-entry']);
  assert.equal(result.overflowCount, 1);
});

test('applyNameTemplate substitutes {nama} case-insensitively with fallback', () => {
  assert.equal(applyNameTemplate('Halo {nama}, apa kabar {NAMA}?', 'Budi'), 'Halo Budi, apa kabar Budi?');
  assert.equal(applyNameTemplate('Halo {nama}!', null, 'Kak'), 'Halo Kak!');
  assert.equal(applyNameTemplate('Halo {nama}!', '', ''), 'Halo!');
});

// ─── media-upload.helper tests ────────────────────────────────────────────────

const PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde
]);

const MP4_BUF = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
  0x00, 0x00, 0x00, 0x08, 0x6d, 0x64, 0x61, 0x74
]);

const OGG_BUF = Buffer.concat([
  Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]),
  Buffer.alloc(32, 0)
]);

const CFB_BUF = Buffer.concat([
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  Buffer.alloc(504, 0)
]);

const ZIP_BUF = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]),
  Buffer.alloc(40, 0)
]);

const TXT_BUF = Buffer.from('Halo, ini file teks biasa.\n', 'utf8');
const HTML_BUF = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>', 'utf8');

test('detectMimeFromMagicBytes identifies png, mp4, ogg/oga, doc, docx, xlsx, txt', async () => {
  assert.equal(await detectMimeFromMagicBytes(PNG_BUF, 'application/octet-stream', 'photo.png'), 'image/png');
  assert.equal(await detectMimeFromMagicBytes(MP4_BUF, 'video/mp4', 'clip.mp4'), 'video/mp4');
  assert.equal(await detectMimeFromMagicBytes(OGG_BUF, 'audio/ogg', 'voice.ogg'), 'audio/ogg');
  assert.equal(await detectMimeFromMagicBytes(OGG_BUF, 'audio/oga', 'voice.oga'), 'audio/oga');
  assert.equal(await detectMimeFromMagicBytes(CFB_BUF, 'application/msword', 'legacy.doc'), 'application/msword');
  assert.equal(
    await detectMimeFromMagicBytes(
      ZIP_BUF,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'surat.docx'
    ),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
  assert.equal(
    await detectMimeFromMagicBytes(
      ZIP_BUF,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'data.xlsx'
    ),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  assert.equal(await detectMimeFromMagicBytes(TXT_BUF, 'text/plain', 'note.txt'), 'text/plain');
});

test('validateUploadedMediaForAccount allows configured MIME types and blocks text/html & disallowed MIME', async () => {
  const account = {
    allowMedia: true,
    maxFileSize: 5,
    allowedMimeTypes: [
      'image/png',
      'video/mp4',
      'audio/ogg',
      'audio/oga',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain',
      'text/html'
    ]
  };

  const pngRes = await validateUploadedMediaForAccount(account, {
    buffer: PNG_BUF, size: PNG_BUF.length, mimetype: 'image/png', originalname: 'a.png'
  });
  assert.equal(pngRes.ok, true);
  assert.equal(pngRes.mediaType, 'image');

  const mp4Res = await validateUploadedMediaForAccount(account, {
    buffer: MP4_BUF, size: MP4_BUF.length, mimetype: 'video/mp4', originalname: 'v.mp4'
  });
  assert.equal(mp4Res.ok, true);
  assert.equal(mp4Res.mediaType, 'video');

  const oggRes = await validateUploadedMediaForAccount(account, {
    buffer: OGG_BUF, size: OGG_BUF.length, mimetype: 'audio/ogg', originalname: 'a.ogg'
  });
  assert.equal(oggRes.ok, true);
  assert.equal(oggRes.mediaType, 'audio');

  const ogaRes = await validateUploadedMediaForAccount(account, {
    buffer: OGG_BUF, size: OGG_BUF.length, mimetype: 'audio/oga', originalname: 'a.oga'
  });
  assert.equal(ogaRes.ok, true);
  assert.equal(ogaRes.mediaType, 'audio');

  const docRes = await validateUploadedMediaForAccount(account, {
    buffer: CFB_BUF, size: CFB_BUF.length, mimetype: 'application/msword', originalname: 'old.doc'
  });
  assert.equal(docRes.ok, true);
  assert.equal(docRes.mediaType, 'document');

  const docxRes = await validateUploadedMediaForAccount(account, {
    buffer: ZIP_BUF,
    size: ZIP_BUF.length,
    mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    originalname: 'new.docx'
  });
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.mediaType, 'document');

  const xlsxRes = await validateUploadedMediaForAccount(account, {
    buffer: ZIP_BUF,
    size: ZIP_BUF.length,
    mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    originalname: 'sheet.xlsx'
  });
  assert.equal(xlsxRes.ok, true);
  assert.equal(xlsxRes.mediaType, 'document');

  const txtRes = await validateUploadedMediaForAccount(account, {
    buffer: TXT_BUF, size: TXT_BUF.length, mimetype: 'text/plain', originalname: 'readme.txt'
  });
  assert.equal(txtRes.ok, true);
  assert.equal(txtRes.mediaType, 'document');

  const htmlRes = await validateUploadedMediaForAccount(account, {
    buffer: HTML_BUF, size: HTML_BUF.length, mimetype: 'text/html', originalname: 'evil.html'
  });
  assert.equal(htmlRes.ok, false);
  assert.equal(htmlRes.status, 400);
});

test('detectMimeFromMagicBytes detects markdown files safely and rejects embedded script', async () => {
  const fs = require('fs');
  const path = require('path');
  const mdBuf = Buffer.from('# Panduan\n\nIni konten markdown.\n', 'utf8');
  const xssMdBuf = Buffer.from('# Judul\n<script>alert(1)</script>\n', 'utf8');
  const csWabotBuf = fs.readFileSync(path.resolve(__dirname, '../docs/cs-wabot.md'));

  assert.equal(await detectMimeFromMagicBytes(mdBuf, 'text/markdown', 'faq.md'), 'text/markdown');
  assert.equal(await detectMimeFromMagicBytes(mdBuf, 'application/octet-stream', 'faq.md'), 'text/markdown');
  assert.equal(await detectMimeFromMagicBytes(csWabotBuf, 'text/markdown', 'cs-wabot.md'), 'text/markdown');
  assert.equal(await detectMimeFromMagicBytes(xssMdBuf, 'text/markdown', 'evil.md'), null);
});
