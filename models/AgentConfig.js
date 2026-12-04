'use strict';

const { Model } = require('sequelize');

const getCrypto = () => require('../services/crypto.service');

module.exports = (sequelize, DataTypes) => {
  class AgentConfig extends Model {
    static associate(models) {
      AgentConfig.belongsTo(models.WhatsAppAccount, {
        foreignKey: 'whatsappAccountId',
        onDelete: 'CASCADE',
      });
    }

    getDecryptedProviderConfig() {
      if (!this.providerConfigEncrypted) return null;
      const raw = getCrypto().decrypt(this.providerConfigEncrypted);
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch (_) {
        return null;
      }
    }

    setProviderConfig(obj) {
      this.providerConfigEncrypted = obj ? getCrypto().encrypt(JSON.stringify(obj)) : null;
    }

    getDecryptedMcpConfig() {
      if (!this.mcpConfigEncrypted) return null;
      const raw = getCrypto().decrypt(this.mcpConfigEncrypted);
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch (_) {
        return null;
      }
    }

    setMcpConfig(obj) {
      this.mcpConfigEncrypted = obj ? getCrypto().encrypt(JSON.stringify(obj)) : null;
    }
  }

  AgentConfig.init(
    {
      whatsappAccountId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        unique: true,
      },
      isEnabled: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      providerType: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'internal_acp',
      },
      providerConfigEncrypted: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      sessionMode: {
        type: DataTypes.ENUM('per_contact', 'per_account'),
        allowNull: false,
        defaultValue: 'per_contact',
      },
      replyScope: {
        type: DataTypes.ENUM('private_only', 'group_mention', 'all'),
        allowNull: false,
        defaultValue: 'private_only',
      },
      routingMode: {
        type: DataTypes.ENUM('ai_only', 'webhook_only', 'ai_fallback_webhook', 'webhook_fallback_ai', 'parallel'),
        allowNull: false,
        defaultValue: 'ai_only',
      },
      systemPrompt: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      humanTakeoverMinutes: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 30,
      },
      mcpConfigEncrypted: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      allowedTools: {
        type: DataTypes.JSON,
        allowNull: false,
        defaultValue: ['read_file', 'list_dir'],
      },
    },
    {
      sequelize,
      modelName: 'AgentConfig',
    }
  );

  return AgentConfig;
};
