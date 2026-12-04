'use strict';

const { Op } = require('sequelize');
const { WhatsAppAccount, AgentConfig, AgentSession } = require('../models');
const BaileysService = require('../services/baileys.service');
const { resolveMany, lookupLabel } = require('../services/contact-resolver');
const { getSetting } = require('../services/setting.service');
const { listKnowledgeFiles } = require('../services/agent/workspace.service');
const logger = require('../config/logger');

const loadSessionsForAccount = async (userId, accountId) => {
  const rows = await AgentSession.findAll({
    where: {
      whatsappAccountId: accountId,
      remoteJid: { [Op.ne]: '__account__' },
    },
    order: [['lastActiveAt', 'DESC']],
    limit: 30,
    raw: true,
  });

  if (rows.length === 0) return [];
  const labels = await resolveMany(
    rows.map((r) => ({ jid: r.remoteJid, accountId: r.whatsappAccountId })),
    userId,
    (id) => BaileysService.getSocket(id)
  );
  const nowMs = Date.now();
  return rows.map((r) => {
    const resolved = lookupLabel(labels, r.whatsappAccountId, r.remoteJid);
    const isPaused = Boolean(r.pausedUntil && new Date(r.pausedUntil).getTime() > nowMs);
    return {
      ...r,
      label: resolved?.label || r.remoteJid,
      isPaused,
    };
  });
};

// ─── GET /users/agents ────────────────────────────────────────────────────────
exports.getAgentsPage = async (req, res, next) => {
  try {
    const userAccounts = await WhatsAppAccount.findAll({
      where: { userId: req.user.id },
      include: [{
        model: AgentConfig,
        attributes: ['id', 'isEnabled', 'routingMode', 'sessionMode', 'replyScope', 'humanTakeoverMinutes'],
        required: false,
      }],
      order: [['createdAt', 'ASC']],
    });

    const requestedDevice = typeof req.query.device === 'string' ? req.query.device.trim() : '';
    const parsedId = /^\d+$/.test(requestedDevice) ? parseInt(requestedDevice, 10) : null;
    const selectedAccount =
      (parsedId && userAccounts.find((a) => a.id === parsedId)) ||
      userAccounts[0] ||
      null;

    const globalEnabled = getSetting('agent_global_enabled', true) !== false;
    const canUseAgent = Boolean(req.user?.canUseAgent);

    let agentConfigData = null;
    let knowledgeFiles = [];
    let agentSessions = [];

    if (selectedAccount) {
      const cfg = await AgentConfig.findOne({ where: { whatsappAccountId: selectedAccount.id } });
      const mcp = canUseAgent && cfg ? cfg.getDecryptedMcpConfig() : null;
      agentConfigData = cfg
        ? {
          isEnabled: cfg.isEnabled,
          providerType: cfg.providerType,
          sessionMode: cfg.sessionMode,
          replyScope: cfg.replyScope,
          routingMode: cfg.routingMode || 'ai_only',
          systemPrompt: cfg.systemPrompt || '',
          humanTakeoverMinutes: cfg.humanTakeoverMinutes,
          allowedTools: Array.isArray(cfg.allowedTools) ? cfg.allowedTools : ['read_file', 'list_dir'],
          hasMcpConfig: Boolean(mcp?.spreadsheetId && mcp?.serviceAccountJson),
          spreadsheetId: mcp?.spreadsheetId || '',
        }
        : {
          isEnabled: false,
          providerType: 'internal_acp',
          sessionMode: 'per_contact',
          replyScope: 'private_only',
          routingMode: 'ai_only',
          systemPrompt: '',
          humanTakeoverMinutes: 30,
          allowedTools: ['read_file', 'list_dir'],
          hasMcpConfig: false,
          spreadsheetId: '',
        };

      if (canUseAgent) {
        knowledgeFiles = listKnowledgeFiles(req.user.id, selectedAccount.id);
        agentSessions = await loadSessionsForAccount(req.user.id, selectedAccount.id);
      }
    }

    return res.render('user-agents', {
      title: 'AI Agent',
      user: req.user,
      userAccounts,
      selectedAccount,
      canUseAgent,
      globalEnabled,
      agentConfigData,
      knowledgeFiles,
      agentSessions,
      csrfToken: req.csrfToken(),
      messages: req.flash(),
    });
  } catch (err) {
    logger.error('[agentPages.getAgentsPage]', err);
    next(err);
  }
};

// ─── GET /users/agents/sessions?device=<id> ───────────────────────────────────
exports.getAgentSessionsJson = async (req, res) => {
  try {
    if (!req.user?.canUseAgent) {
      return res.status(403).json({ error: 'Akses AI Agent belum diaktifkan.' });
    }
    const rawDevice = typeof req.query.device === 'string' ? req.query.device.trim() : '';
    if (!/^\d+$/.test(rawDevice)) {
      return res.status(400).json({ error: 'ID device tidak valid.' });
    }
    const account = await WhatsAppAccount.findOne({
      where: { id: parseInt(rawDevice, 10), userId: req.user.id },
      attributes: ['id'],
    });
    if (!account) {
      return res.status(404).json({ error: 'Device tidak ditemukan.' });
    }
    const sessions = await loadSessionsForAccount(req.user.id, account.id);
    return res.json({ sessions });
  } catch (err) {
    logger.error('[agentPages.getAgentSessionsJson]', err);
    return res.status(500).json({ error: 'Gagal memuat daftar sesi AI Agent.' });
  }
};
