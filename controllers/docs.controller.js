'use strict';
// controllers/docs.controller.js — Halaman publik Panduan Pengguna.
// Merender docs/PANDUAN-PENGGUNA.md (file milik repo sendiri) menjadi HTML.
// Publik (tanpa login) supaya bisa dibuka dari landing page maupun dari dalam app.
const fs = require('fs');
const path = require('path');
const { marked } = require('marked');
const logger = require('../config/logger');
const { WhatsAppAccount } = require('../models');

const MD_PATH = path.join(__dirname, '..', 'docs', 'PANDUAN-PENGGUNA.md');
const SESSION_PLACEHOLDER = 'SESSION_ID_PERANGKAT';

// marked 18: renderer parsial HANYA boleh dipasang lewat marked.use() (merge
// dengan renderer default). Melewatkannya via opsi marked.parse() justru
// MENGGANTI seluruh renderer sehingga heading/dll hilang.
marked.use({
    renderer: {
        // Jangan pernah render raw HTML dari markdown apa adanya.
        html(token) {
            const t = typeof token === 'string' ? token : token.text;
            return escapeHtml(t);
        },
    },
});

// Slug gaya GitHub — harus cocok dengan link anchor di dalam dokumen.
const githubSlug = (text) => String(text).toLowerCase().trim()
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\s\-_]/gu, '')
    // Satu spasi = satu strip (jangan collapse): "Kontak — buku" -> "kontak--buku",
    // sama seperti slug GitHub yang dipakai link anchor di dalam dokumen.
    .replace(/\s/g, '-');

const escapeHtml = (s) => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// marked meng-escape & menjadi &amp; di dalam heading — decode dulu sebelum slug.
const decodeEntities = (s) => String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

// Hapus seksi "Daftar isi" dari markdown — TOC dirender sendiri sebagai <details>.
const stripTocSection = (md) => {
    const lines = md.split('\n');
    const start = lines.findIndex((l) => l.trim() === '## Daftar isi');
    if (start === -1) return md;
    let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
    if (end === -1) end = lines.length;
    const kept = [...lines.slice(0, start), ...lines.slice(end)];
    // Buang garis '---' yang tertinggal tepat di posisi seksi yang dihapus.
    if (kept[start] && kept[start].trim() === '---') kept.splice(start, 1);
    return kept.join('\n');
};

// Cache kecil: parse ulang hanya bila file berubah.
let cache = { mtimeMs: 0, toc: [], html: '' };

const renderGuide = () => {
    const stat = fs.statSync(MD_PATH);
    if (cache.mtimeMs === stat.mtimeMs && cache.html) return cache;
    const raw = fs.readFileSync(MD_PATH, 'utf8');
    const md = stripTocSection(raw);
    let html = marked.parse(md);
    // marked 18 tidak memberi id pada heading — tambahkan agar anchor TOC berfungsi.
    // Tabel dibungkus div scroll agar tidak meluber di layar kecil.
    const toc = [];
    html = html.replace(/<h([12])>([\s\S]*?)<\/h\1>/g, (m, depth, inner) => {
        const plain = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim();
        const id = depth === '1' ? 'panduan' : githubSlug(plain);
        if (depth === '2') toc.push({ id, text: plain });
        return `<h${depth} id="${id}">${inner}</h${depth}>`;
    });
    html = html.replace(/<table>/g, '<div class="overflow-x-auto"><table>');
    html = html.replace(/<\/table>/g, '</table></div>');
    cache = { mtimeMs: stat.mtimeMs, toc, html };
    return cache;
};

const selectUserDevice = (devices, requestedDeviceId) => {
    if (!Array.isArray(devices) || devices.length === 0) return null;
    if (requestedDeviceId) {
        const match = devices.find((d) => String(d.id) === String(requestedDeviceId));
        if (match) return match;
    }
    return devices[0];
};

const applyDeviceSession = (html, selectedDevice) => {
    const replacement = selectedDevice?.sessionId ? escapeHtml(selectedDevice.sessionId) : SESSION_PLACEHOLDER;
    return String(html).replaceAll(SESSION_PLACEHOLDER, replacement);
};

const getPanduan = async (req, res) => {
    try {
        const { toc, html } = renderGuide();
        let devices = [];
        if (req.user && req.user.id) {
            try {
                const rows = await WhatsAppAccount.findAll({
                    where: { userId: req.user.id },
                    attributes: ['id', 'name', 'sessionId', 'status'],
                    order: [['createdAt', 'ASC'], ['id', 'ASC']],
                });
                devices = rows.map((row) => ({
                    id: row.id,
                    name: row.name,
                    sessionId: row.sessionId,
                    status: row.status,
                }));
            } catch (dbErr) {
                logger.warn('Gagal mengambil daftar device untuk panduan:', dbErr);
            }
        }
        const selectedDevice = selectUserDevice(devices, req.query?.device);
        const contentHtml = applyDeviceSession(html, selectedDevice);
        res.render('panduan', {
            user: req.user || null,
            toc,
            contentHtml,
            devices,
            selectedDevice,
            sessionPlaceholder: SESSION_PLACEHOLDER,
        });
    } catch (err) {
        logger.error('Gagal memuat panduan:', err);
        res.status(500).send('<h1>500 - Server Error</h1><p>Panduan tidak dapat dimuat saat ini.</p>');
    }
};

module.exports = { getPanduan, selectUserDevice, applyDeviceSession, renderGuide };
