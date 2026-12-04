'use strict';

const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class AgentSession extends Model {
    static associate(models) {
      AgentSession.belongsTo(models.WhatsAppAccount, {
        foreignKey: 'whatsappAccountId',
        onDelete: 'CASCADE',
      });
    }
  }

  AgentSession.init(
    {
      whatsappAccountId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      remoteJid: {
        type: DataTypes.STRING,
        allowNull: false,
      },
      acpSessionId: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      pausedUntil: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      lastActiveAt: {
        type: DataTypes.DATE,
        allowNull: true,
      },
    },
    {
      sequelize,
      modelName: 'AgentSession',
      indexes: [
        {
          unique: true,
          fields: ['whatsappAccountId', 'remoteJid'],
          name: 'agent_sessions_account_jid_unique',
        },
      ],
    }
  );

  return AgentSession;
};
