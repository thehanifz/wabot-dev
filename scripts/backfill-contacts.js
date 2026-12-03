/**
 * scripts/backfill-contacts.js — Backfill SATU KALI: isi tabel Contacts dari
 * JID unik yang sudah ada di Messages / OutgoingMessages.
 *
 * - JID @s.whatsapp.net -> phone terurai otomatis dari JID.
 * - Nama diambil dari snapshot senderName terbaru bila ada.
 * - Grup dibuat barisnya (nama diisi belakangan via groupMetadata).
 * - LID dibiarkan tanpa nama sampai ter-resolve otomatis (USync) atau manual.
 *
 * Aman dijalankan ulang: findOrCreate + hanya mengisi field yang masih kosong,
 * entri manual tidak pernah ditimpa.
 *
 * Cara pakai:
 *   node scripts/backfill-contacts.js
 */

require('dotenv').config();
const { sequelize, Message, OutgoingMessage, WhatsAppAccount, Contact } = require('../models');
const { phoneFromJid, jidType } = require('../services/contact.service');

(async () => {
    console.log('=== Backfill Contacts dari Messages ===\n');

    try {
        const accounts = await WhatsAppAccount.findAll({ attributes: ['id', 'userId'] });
        const userByAccount = new Map(accounts.map((a) => [a.id, a.userId]));
        if (accounts.length === 0) {
            console.log('Tidak ada akun. Selesai.');
            process.exit(0);
        }

        // Kumpulkan JID unik + snapshot nama terbaru per (accountId, jid).
        const seen = new Map(); // key `${accountId}|${jid}` -> { userId, accountId, jid, name }
        const remember = (userId, accountId, jid, name) => {
            if (!userId || !accountId || !jid) return;
            const key = `${accountId}|${jid}`;
            const prev = seen.get(key);
            if (!prev) seen.set(key, { userId, accountId, jid, name: name || null });
            else if (!prev.name && name) prev.name = name;
        };

        const messages = await Message.findAll({
            attributes: ['accountId', 'from', 'senderId', 'groupId', 'senderName'],
            order: [['timestamp', 'DESC']],
        });
        for (const m of messages) {
            const userId = userByAccount.get(m.accountId);
            if (!userId) continue;
            remember(userId, m.accountId, m.from, m.senderName);
            remember(userId, m.accountId, m.senderId, m.senderName);
            remember(userId, m.accountId, m.groupId, null);
        }

        const outgoing = await OutgoingMessage.findAll({ attributes: ['accountId', 'recipient'] });
        for (const o of outgoing) {
            const userId = userByAccount.get(o.accountId);
            if (!userId) continue;
            remember(userId, o.accountId, o.recipient, null);
        }

        console.log(`Ditemukan ${seen.size} JID unik dari ${messages.length} pesan masuk + ${outgoing.length} pesan keluar.`);

        let created = 0;
        let existed = 0;
        let failed = 0;

        for (const { userId, accountId, jid, name } of seen.values()) {
            try {
                const type = jidType(jid);
                const [contact, wasCreated] = await Contact.findOrCreate({
                    where: { accountId, jid },
                    defaults: {
                        userId,
                        accountId,
                        jid,
                        type,
                        phone: phoneFromJid(jid),
                        name: name || null,
                        source: type === 'group' ? 'group-metadata' : 'pushName',
                        lastSeenAt: new Date(),
                    },
                });
                if (wasCreated) {
                    created += 1;
                } else {
                    // Isi nama snapshot bila masih kosong (hormati entri manual).
                    if (contact.source !== 'manual' && !contact.name && name) {
                        await contact.update({ name, source: 'pushName' });
                    }
                    existed += 1;
                }
            } catch (err) {
                failed += 1;
                console.error(`  Gagal ${jid}: ${err.message}`);
            }
        }

        console.log(`\nSelesai — dibuat: ${created}, sudah ada: ${existed}, gagal: ${failed}`);
        console.log('Catatan: LID tanpa nama menunggu resolve otomatis (USync) atau diisi manual di halaman Kontak.');
        await sequelize.close();
        process.exit(0);
    } catch (err) {
        console.error('[ERROR]', err);
        process.exit(1);
    }
})();
