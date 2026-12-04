'use strict';

/**
 * Kontrak interface standar seluruh provider AI Agent (internal_acp maupun BYOA v4.3+).
 */
class BaseProvider {
  async sendMessage(_payload) {
    throw new Error('sendMessage() wajib diimplementasikan oleh provider.');
  }

  async resetSession(_payload) {
    throw new Error('resetSession() wajib diimplementasikan oleh provider.');
  }

  async stop(_payload) {
    throw new Error('stop() wajib diimplementasikan oleh provider.');
  }
}

module.exports = BaseProvider;
