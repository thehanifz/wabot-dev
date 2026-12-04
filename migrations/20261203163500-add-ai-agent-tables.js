'use strict';

/**
 * Migrasi v4.2.0 (2026-12-03):
 * - Tambah kolom izin & kuota AI Agent pada tabel Users.
 * - Seed konfigurasi global AI Agent pada tabel Settings.
 * - Buat tabel AgentConfigs (1:1 dengan WhatsAppAccounts) dan AgentSessions.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const userDesc = await queryInterface.describeTable('Users');

    if (!userDesc.canUseAgent) {
      await queryInterface.addColumn('Users', 'canUseAgent', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
    if (!userDesc.agentDailyLimit) {
      await queryInterface.addColumn('Users', 'agentDailyLimit', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 100,
      });
    }
    if (!userDesc.agentDailyUsed) {
      await queryInterface.addColumn('Users', 'agentDailyUsed', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      });
    }
    if (!userDesc.agentUsageResetAt) {
      await queryInterface.addColumn('Users', 'agentUsageResetAt', {
        type: Sequelize.DATE,
        allowNull: true,
      });
    }
    if (!userDesc.allowedAgentProviders) {
      await queryInterface.addColumn('Users', 'allowedAgentProviders', {
        type: Sequelize.JSON,
        allowNull: false,
        defaultValue: ['internal_acp'],
      });
    }

    const now = new Date();
    const defaultSettings = [
      { key: 'agent_global_enabled', value: 'true', type: 'boolean', group: 'agent' },
      { key: 'agent_max_concurrent_processes', value: '5', type: 'number', group: 'agent' },
      { key: 'agent_idle_timeout_minutes', value: '10', type: 'number', group: 'agent' },
    ];
    for (const s of defaultSettings) {
      await queryInterface.sequelize.query(
        `INSERT INTO "Settings" ("key", "value", "type", "group", "createdAt", "updatedAt")
         VALUES (:key, :value, :type, :group, :now, :now)
         ON CONFLICT ("key") DO NOTHING`,
        { replacements: { ...s, now } }
      );
    }

    const existingTables = await queryInterface.showAllTables();
    const tableSet = new Set(existingTables.map((t) => (typeof t === 'string' ? t : t.tableName)));

    if (!tableSet.has('AgentConfigs')) {
      await queryInterface.createTable('AgentConfigs', {
        id: {
          type: Sequelize.INTEGER,
          primaryKey: true,
          autoIncrement: true,
          allowNull: false,
        },
        whatsappAccountId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          unique: true,
          references: { model: 'WhatsAppAccounts', key: 'id' },
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE',
        },
        isEnabled: {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
        },
        providerType: {
          type: Sequelize.STRING,
          allowNull: false,
          defaultValue: 'internal_acp',
        },
        providerConfigEncrypted: {
          type: Sequelize.TEXT,
          allowNull: true,
        },
        sessionMode: {
          type: Sequelize.ENUM('per_contact', 'per_account'),
          allowNull: false,
          defaultValue: 'per_contact',
        },
        replyScope: {
          type: Sequelize.ENUM('private_only', 'group_mention', 'all'),
          allowNull: false,
          defaultValue: 'private_only',
        },
        systemPrompt: {
          type: Sequelize.TEXT,
          allowNull: true,
        },
        humanTakeoverMinutes: {
          type: Sequelize.INTEGER,
          allowNull: false,
          defaultValue: 30,
        },
        mcpConfigEncrypted: {
          type: Sequelize.TEXT,
          allowNull: true,
        },
        allowedTools: {
          type: Sequelize.JSON,
          allowNull: false,
          defaultValue: ['read_file', 'list_dir'],
        },
        createdAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
        updatedAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
      });
    }

    if (!tableSet.has('AgentSessions')) {
      await queryInterface.createTable('AgentSessions', {
        id: {
          type: Sequelize.INTEGER,
          primaryKey: true,
          autoIncrement: true,
          allowNull: false,
        },
        whatsappAccountId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'WhatsAppAccounts', key: 'id' },
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE',
        },
        remoteJid: {
          type: Sequelize.STRING,
          allowNull: false,
        },
        acpSessionId: {
          type: Sequelize.STRING,
          allowNull: true,
        },
        pausedUntil: {
          type: Sequelize.DATE,
          allowNull: true,
        },
        lastActiveAt: {
          type: Sequelize.DATE,
          allowNull: true,
        },
        createdAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
        updatedAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
      });

      await queryInterface.addIndex('AgentSessions', ['whatsappAccountId', 'remoteJid'], {
        unique: true,
        name: 'agent_sessions_account_jid_unique',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('AgentSessions');
    await queryInterface.dropTable('AgentConfigs');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_AgentConfigs_sessionMode";');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_AgentConfigs_replyScope";');

    await queryInterface.sequelize.query(
      `DELETE FROM "Settings" WHERE "key" IN ('agent_global_enabled', 'agent_max_concurrent_processes', 'agent_idle_timeout_minutes')`
    );

    const userDesc = await queryInterface.describeTable('Users');
    if (userDesc.allowedAgentProviders) await queryInterface.removeColumn('Users', 'allowedAgentProviders');
    if (userDesc.agentUsageResetAt) await queryInterface.removeColumn('Users', 'agentUsageResetAt');
    if (userDesc.agentDailyUsed) await queryInterface.removeColumn('Users', 'agentDailyUsed');
    if (userDesc.agentDailyLimit) await queryInterface.removeColumn('Users', 'agentDailyLimit');
    if (userDesc.canUseAgent) await queryInterface.removeColumn('Users', 'canUseAgent');
  },
};
