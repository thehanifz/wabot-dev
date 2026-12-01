'use strict';

/**
 * Migrasi pertama (2026-12-01):
 * - Membuat tabel Contacts (pemetaan JID -> nomor HP -> nama kontak).
 * - Menambah kolom senderName di Messages (snapshot pushName saat pesan masuk).
 *
 * BASELINE: tabel yang sudah ada di database (dibuat dulu oleh
 * sequelize.sync({ alter: true })) TIDAK dibuatkan migrasi pembuatan ulang.
 * Migrasi hanya untuk perubahan skema BARU. Pelacakan migrasi yang sudah
 * jalan tersimpan di tabel SequelizeMeta (dibuat otomatis oleh Umzug/CLI).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('Contacts', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      jid: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      type: {
        type: Sequelize.ENUM('contact', 'group'),
        allowNull: false,
        defaultValue: 'contact',
      },
      phone: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      name: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      source: {
        type: Sequelize.ENUM('pushName', 'contacts-event', 'usync', 'group-metadata', 'manual'),
        allowNull: false,
        defaultValue: 'pushName',
      },
      lastSeenAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
    });

    await queryInterface.addIndex('Contacts', ['userId', 'jid'], {
      unique: true,
      name: 'contacts_userId_jid_unique',
    });
    await queryInterface.addIndex('Contacts', ['userId', 'type'], {
      name: 'contacts_userId_type',
    });

    await queryInterface.addColumn('Messages', 'senderName', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('Messages', 'senderName');
    await queryInterface.dropTable('Contacts');
  },
};
