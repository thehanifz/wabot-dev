'use strict';

const { AcpClient } = require('./acp-client');
const { getSetting } = require('../setting.service');
const logger = require('../../config/logger');

const processes = new Map(); // accountId -> { client, userId, accountId, workspaceDir, allowedToolsHash, busy, lastActiveAt, idleTimer }

const getMaxConcurrent = () => {
  const n = Number(getSetting('agent_max_concurrent_processes', 5));
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 25) : 5;
};

const getIdleTimeoutMs = () => {
  const mins = Number(getSetting('agent_idle_timeout_minutes', 10));
  const clamped = Number.isFinite(mins) && mins >= 1 ? Math.min(mins, 120) : 10;
  return clamped * 60 * 1000;
};

const clearIdleTimer = (entry) => {
  if (entry?.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
};

const scheduleIdleTimeout = (accountId) => {
  const entry = processes.get(accountId);
  if (!entry) return;
  clearIdleTimer(entry);

  entry.idleTimer = setTimeout(() => {
    const current = processes.get(accountId);
    if (!current || current.busy) return;
    logger.info(`[AgentManager] Idle timeout tercapai, menghentikan proses agy acp account=${accountId}`);
    killByAccountId(accountId).catch((err) => logger.warn('[AgentManager] Idle stop error:', err.message));
  }, getIdleTimeoutMs());
  if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
};

const evictOldestIdleIfNeeded = async () => {
  const maxConcurrent = getMaxConcurrent();
  if (processes.size < maxConcurrent) return;

  let oldestEntry = null;
  for (const entry of processes.values()) {
    if (entry.busy) continue;
    if (!oldestEntry || entry.lastActiveAt < oldestEntry.lastActiveAt) {
      oldestEntry = entry;
    }
  }

  if (!oldestEntry) {
    throw new Error('Kapasitas proses AI Agent sedang penuh. Coba beberapa saat lagi.');
  }

  logger.info(`[AgentManager] LRU cap (${maxConcurrent}) tercapai, evict account=${oldestEntry.accountId}`);
  await killByAccountId(oldestEntry.accountId);
};

const getOrSpawnEntry = async ({ accountId, userId, workspaceDir, allowedTools }) => {
  const toolsKey = JSON.stringify(allowedTools || []);
  const existing = processes.get(accountId);

  if (existing && existing.client && !existing.client.stopped) {
    if (existing.allowedToolsHash === toolsKey && existing.workspaceDir === workspaceDir) {
      existing.lastActiveAt = Date.now();
      scheduleIdleTimeout(accountId);
      return existing;
    }
    if (!existing.busy) {
      await killByAccountId(accountId);
    }
  }

  await evictOldestIdleIfNeeded();

  const client = new AcpClient({ workspaceDir, allowedTools });
  const entry = {
    accountId,
    userId,
    workspaceDir,
    allowedToolsHash: toolsKey,
    client,
    busy: false,
    lastActiveAt: Date.now(),
    idleTimer: null,
  };

  processes.set(accountId, entry);
  client.on('exit', () => {
    if (processes.get(accountId)?.client === client) {
      clearIdleTimer(entry);
      processes.delete(accountId);
    }
  });

  try {
    await client.start();
    scheduleIdleTimeout(accountId);
    return entry;
  } catch (err) {
    clearIdleTimer(entry);
    processes.delete(accountId);
    throw err;
  }
};

const runWithClient = async (opts, fn) => {
  const entry = await getOrSpawnEntry(opts);
  entry.busy = true;
  entry.lastActiveAt = Date.now();
  clearIdleTimer(entry);
  try {
    return await fn(entry.client);
  } finally {
    entry.busy = false;
    entry.lastActiveAt = Date.now();
    if (processes.get(opts.accountId) === entry) {
      scheduleIdleTimeout(opts.accountId);
    }
  }
};

const killByAccountId = async (accountId) => {
  const entry = processes.get(accountId);
  if (!entry) return false;
  clearIdleTimer(entry);
  processes.delete(accountId);
  await entry.client.stop();
  return true;
};

const killByUserId = async (userId) => {
  const uid = Number(userId);
  const targets = [];
  for (const [accountId, entry] of processes.entries()) {
    if (Number(entry.userId) === uid) {
      targets.push(accountId);
    }
  }
  await Promise.all(targets.map((aid) => killByAccountId(aid)));
  return targets.length;
};

const killAll = async () => {
  const ids = Array.from(processes.keys());
  await Promise.all(ids.map((aid) => killByAccountId(aid)));
  return ids.length;
};

const getStatusSnapshot = () => {
  return Array.from(processes.values()).map((e) => ({
    accountId: e.accountId,
    userId: e.userId,
    busy: e.busy,
    lastActiveAt: e.lastActiveAt,
  }));
};

module.exports = {
  runWithClient,
  killByAccountId,
  killByUserId,
  killAll,
  getStatusSnapshot,
};
