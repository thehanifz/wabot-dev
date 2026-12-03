'use strict';

const net = require('net');
const dns = require('dns').promises;

const stripBracketsAndZone = (rawHost) => {
    if (typeof rawHost !== 'string') return '';
    let host = rawHost.trim().toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
        host = host.slice(1, -1);
    }
    const zoneIdx = host.indexOf('%');
    if (zoneIdx !== -1) {
        host = host.slice(0, zoneIdx);
    }
    return host;
};

const isPrivateIpv4 = (ip) => {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
        return false;
    }
    const [a, b, c] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (IMDS / link-local)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // Multicast & reserved
    return false;
};

const expandIpv6ToWords = (ip) => {
    const bare = stripBracketsAndZone(ip);
    if (net.isIPv6(bare) === false) return null;

    let work = bare;
    // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
    const lastColon = work.lastIndexOf(':');
    const tail = work.slice(lastColon + 1);
    if (tail.includes('.')) {
        if (!net.isIPv4(tail)) return null;
        const octets = tail.split('.').map(Number);
        const hi = ((octets[0] << 8) | octets[1]).toString(16);
        const lo = ((octets[2] << 8) | octets[3]).toString(16);
        work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
    }

    const doubleColonParts = work.split('::');
    if (doubleColonParts.length > 2) return null;

    let left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    let right = doubleColonParts.length === 2 && doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;

    const full = [
        ...left,
        ...Array(doubleColonParts.length === 2 ? missing : 0).fill('0'),
        ...right,
    ];
    if (full.length !== 8) return null;

    return full.map((h) => parseInt(h || '0', 16));
};

const isPrivateIp = (rawIp) => {
    const clean = stripBracketsAndZone(rawIp);
    if (!clean) return false;

    if (net.isIPv4(clean)) {
        return isPrivateIpv4(clean);
    }

    if (net.isIPv6(clean)) {
        const words = expandIpv6ToWords(clean);
        if (!words) return true;

        const isAllZero = words.every((w) => w === 0);
        if (isAllZero) return true; // ::

        const isLoopback = words.slice(0, 7).every((w) => w === 0) && words[7] === 1;
        if (isLoopback) return true; // ::1

        // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
        const isMapped =
            words.slice(0, 5).every((w) => w === 0) &&
            (words[5] === 0xffff || words[5] === 0);
        if (isMapped) {
            const v4 = [
                (words[6] >> 8) & 0xff,
                words[6] & 0xff,
                (words[7] >> 8) & 0xff,
                words[7] & 0xff,
            ].join('.');
            return isPrivateIpv4(v4);
        }

        // ULA fc00::/7 (0xfc00..0xfdff)
        if ((words[0] & 0xfe00) === 0xfc00) return true;
        // Link-local fe80::/10 (0xfe80..0xfebf)
        if ((words[0] & 0xffc0) === 0xfe80) return true;
        // Multicast ff00::/8
        if ((words[0] & 0xff00) === 0xff00) return true;
        // 6to4 2002::/16 (block if embedded IPv4 is private)
        if (words[0] === 0x2002) {
            const v4 = [
                (words[1] >> 8) & 0xff,
                words[1] & 0xff,
                (words[2] >> 8) & 0xff,
                words[2] & 0xff,
            ].join('.');
            if (isPrivateIpv4(v4)) return true;
        }
        return false;
    }

    return false;
};

const isBlockedHostname = (rawHostname) => {
    const host = stripBracketsAndZone(rawHostname).replace(/\.+$/, '');
    if (!host) return true;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
        return true;
    }
    return isPrivateIp(host);
};

/**
 * Validates an HTTPS webhook URL synchronously (format, protocol, host/IP literal).
 */
const validateWebhookUrl = (webhookUrl) => {
    if (!webhookUrl) return null;
    if (typeof webhookUrl !== 'string') {
        const err = new Error('Webhook URL tidak valid.');
        err.statusCode = 400;
        throw err;
    }

    const trimmed = webhookUrl.trim();
    if (!trimmed) return null;

    let parsedUrl;
    try {
        parsedUrl = new URL(trimmed);
    } catch (_) {
        const err = new Error('Webhook URL tidak valid.');
        err.statusCode = 400;
        throw err;
    }

    if (parsedUrl.protocol !== 'https:') {
        const err = new Error('Webhook URL harus menggunakan HTTPS. HTTP tidak diizinkan karena alasan keamanan.');
        err.statusCode = 400;
        throw err;
    }

    if (isBlockedHostname(parsedUrl.hostname)) {
        const err = new Error('Webhook URL ditolak karena potensi SSRF ke host internal.');
        err.statusCode = 400;
        throw err;
    }

    return parsedUrl.toString();
};

/**
 * Resolves hostname via DNS and verifies every returned address is public.
 * Returns the first validated record for DNS-pinning.
 */
const resolveAndAssertPublicHost = async (rawHostname) => {
    const cleanHost = stripBracketsAndZone(rawHostname).replace(/\.+$/, '');
    if (isBlockedHostname(cleanHost)) {
        throw new Error(`Host diblokir karena mengarah ke alamat internal: ${cleanHost}`);
    }

    if (net.isIP(cleanHost)) {
        return { address: cleanHost, family: net.isIPv6(cleanHost) ? 6 : 4 };
    }

    const records = await dns.lookup(cleanHost, { all: true });
    if (!Array.isArray(records) || records.length === 0) {
        throw new Error(`DNS tidak menghasilkan alamat untuk host: ${cleanHost}`);
    }

    for (const rec of records) {
        if (isPrivateIp(rec.address)) {
            throw new Error(`DNS mengarah ke IP privat/internal (${rec.address})`);
        }
    }

    return { address: records[0].address, family: records[0].family };
};

/**
 * Validates that a Referer/redirect URL stays on the same origin or relative path.
 */
const getSafeRedirectTarget = (rawReferer, fallback = '/dashboard') => {
    if (!rawReferer || typeof rawReferer !== 'string') return fallback;

    const trimmed = rawReferer.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        return trimmed;
    }

    const baseUrl = process.env.BASE_URL ? process.env.BASE_URL.trim().replace(/\/$/, '') : '';
    try {
        const parsed = new URL(trimmed);
        if (baseUrl) {
            const parsedBase = new URL(baseUrl);
            if (parsed.origin === parsedBase.origin) {
                return `${parsed.pathname}${parsed.search}`;
            }
        }
    } catch (_) {
        return fallback;
    }

    return fallback;
};

module.exports = {
    isPrivateIp,
    isBlockedHostname,
    validateWebhookUrl,
    resolveAndAssertPublicHost,
    getSafeRedirectTarget,
};
