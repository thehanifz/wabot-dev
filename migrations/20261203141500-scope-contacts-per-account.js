'use strict';

/**
 * Migrasi (2026-12-03):
 * - Memisahkan tabel Contacts per device (accountId -> WhatsAppAccounts.id).
 * - Memetakan baris kontak eksisting milik userId ke device pertama user tersebut,
 *   lalu mengubah index unik dari (userId, jid) menjadi (accountId, jid).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tableDesc = await queryInterface.describeTable('Contacts');

    if (!tableDesc.accountId) {
      await queryInterface.addColumn('Contacts', 'accountId', {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'WhatsAppAccounts', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      });

      // Backfill accountId dari WhatsAppAccount milik userId terkait (ambil device terlama).
      await queryInterface.sequelize.query(`
        UPDATE "Contacts" c
        SET "accountId" = sub.acc_id
        FROM (
          SELECT DISTINCT ON ("userId") "userId", "id" AS acc_id
          FROM "WhatsAppAccounts"
          WHERE "userId" IS NOT NULL
          ORDER BY "userId", "id" ASC
        ) sub
        WHERE c."userId" = sub."userId"
          AND c."accountId" IS NULL;
      `);

      // Hapus baris yatim bila ada user yang sudah tidak punya device sama sekali.
      await queryInterface.sequelize.query(`
        DELETE FROM "Contacts" WHERE "accountId" IS NULL;
      `);

      await queryInterface.changeColumn('Contacts', 'accountId', {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'WhatsAppAccounts', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      });
    }

    const existingIndexes = await queryInterface.showIndex('Contacts');
    const indexNames = new Set(existingIndexes.map((idx) => idx.name));

    if (indexNames.has('contacts_userId_jid_unique')) {
      await queryInterface.removeIndex('Contacts', 'contacts_userId_jid_unique');
    }
    if (indexNames.has('contacts_user_id_jid')) {
      await queryInterface.removeIndex('Contacts', 'contacts_user_id_jid');
    }
    if (indexNames.has('contacts_userId_type')) {
      await queryInterface.removeIndex('Contacts', 'contacts_userId_type');
    }
    if (indexNames.has('contacts_user_id_type')) {
      await queryInterface.removeIndex('Contacts', 'contacts_user_id_type');
    }

    if (!indexNames.has('contacts_accountId_jid_unique')) {
      await queryInterface.addIndex('Contacts', ['accountId', 'jid'], {
        unique: true,
        name: 'contacts_accountId_jid_unique',
      });
    }
    if (!indexNames.has('contacts_accountId_type')) {
      await queryInterface.addIndex('Contacts', ['accountId', 'type'], {
        name: 'contacts_accountId_type',
      });
    }
  },

  async down(queryInterface, Sequelize) {
    const existingIndexes = await queryInterface.showIndex('Contacts');
    const indexNames = new Set(existingIndexes.map((idx) => idx.name));

    if (indexNames.has('contacts_accountId_jid_unique')) {
      await queryInterface.removeIndex('Contacts', 'contacts_accountId_jid_unique');
    }
    if (indexNames.has('contacts_accountId_type')) {
      await queryInterface.removeIndex('Contacts', 'contacts_accountId_type');
    }

    const tableDesc = await queryInterface.describeTable('Contacts');
    if (tableDesc.accountId) {
      await queryInterface.removeColumn('Contacts', 'accountId');
    }

    await queryInterface.addIndex('Contacts', ['userId', 'jid'], {
      unique: true,
      name: 'contacts_userId_jid_unique',
    });
    await queryInterface.addIndex('Contacts', ['userId', 'type'], {
      name: 'contacts_userId_type',
    });
  },
};
