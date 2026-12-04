'use strict';

/**
 * Migrasi v4.2.1 (2026-12-03):
 * - Tambah kolom routingMode pada AgentConfigs untuk mengatur prioritas antara
 *   AI Agent dan Webhook per device.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const desc = await queryInterface.describeTable('AgentConfigs');
    if (!desc.routingMode) {
      await queryInterface.addColumn('AgentConfigs', 'routingMode', {
        type: Sequelize.ENUM('ai_only', 'webhook_only', 'ai_fallback_webhook', 'webhook_fallback_ai', 'parallel'),
        allowNull: false,
        defaultValue: 'ai_only',
      });
    }
  },

  async down(queryInterface) {
    const desc = await queryInterface.describeTable('AgentConfigs');
    if (desc.routingMode) {
      await queryInterface.removeColumn('AgentConfigs', 'routingMode');
    }
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_AgentConfigs_routingMode";');
  },
};
