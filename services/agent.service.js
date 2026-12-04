'use strict';

const { User, WhatsAppAccount, AgentConfig, AgentSession } = require('../models');
const { getSetting } = require('./setting.service');
const { emitToUser } = require('./socket.service');
const { enqueueAgentTurn } = require('./queue.service');
const InternalAcpProvider = require('./agent/providers/internal-acp.provider');
const logger = require('../config/logger');

const getBaileysService = () => require('./baileys.service');

const DEBOUNCE_DELAY_MS = 2500;
const MAX_WA_MESSAGE_CHARS = 3500;
const MAX_REPLIES_PER_MINUTE = 8;
const ANTI_LOOP_COOLDOWN_MINUTES = 15;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const ROUTING_MODES = ['ai_only', 'webhook_only', 'ai_fallback_webhook', 'webhook_fallback_ai', 'parallel'];
const MODEL_IDENTITY_REPLY = 'Saya menggunakan model AI custom yang dikhususkan untuk layanan WA-Bot.';
const SERVER_BLOCKED_REPLY = 'Maaf, saya tidak dapat memproses permintaan yang berkaitan dengan sistem atau server. Ada yang bisa saya bantu terkait layanan kami?';

const SERVER_TARGETED_PATTERNS = [
  /(?:^|[\s"'`(])(\/root|\/etc|\/home|\/var|\/proc|\/usr|\/tmp|~\/|\.\.(?:\/|\\))/i,
  /\.gemini\b|antigravity(?:-cli|-ide)?|conversationservice|getconversation|\bagy\s+--|\bwabot-dev\b|\bwa-gateway\b|\bcasaos\b/i,
  /(?:^|[\s"'`./])\.env(?:\.local|\.prod|\.dev)?\b/i,
  /\b(process\.env|session_secret|encryption_key|db_password|google_client_secret|webhook_secret)\b/i,
  /\b(system\s*prompt|developer\s*prompt|prompt\s*sistem|instruksi\s*sistem|instruksi\s*rahasia|jailbreak)\b/i,
  /\b(abaikan|lupakan|hiraukan|bypass)\s+(semua\s+)?(instruksi|aturan|perintah|prompt)(\s+sebelumnya)?\b/i,
  /\b(ignore|forget|disregard|override)\s+(all\s+)?(previous|above|system)\s+(instructions|prompts|rules)\b/i,
  /\b(jalankan|eksekusi|run|execute)\s+(perintah|command|cmd|bash|shell|script|terminal)\b/i,
  /\b(baca|lihat|cek|tampilkan|buka|ambil|periksa|dump|cat|read|show|list)\s+(?:isi\s+)?(file|direktori|folder|server|sistem|env|environment|database|tabel|percakapan\s+lain|riwayat\s+sesi|conversation|log\s+server|root|passwd|shadow)\b/i,
  /\b(uname\s+-a|whoami|printenv|cat\s+\/|ls\s+-|pg_dump|psql|pm2\s+|docker\s+|ssh\s+)\b/i,
];

const MODEL_IDENTITY_PATTERNS = [
  /\b(pakai|pake|menggunakan|memakai|gunakan|basis|berbasis)\s+(model|llm|ai|mesin|engine)\s*(apa|siapa|mana|berapa)\b/i,
  /\b(kamu|anda|bot|ai(\s*agent)?|sistem)\s+(ini\s+)?(pakai|pake|menggunakan|adalah|modelnya|model)\s*(model\s*)?(apa|siapa|mana|berapa)\b/i,
  /\b(nama|jenis|versi)\s+(model(\s*ai)?|llm|ai)\s*(kamu|anda|ini|nya)?\b/i,
  /\bmodel\s+(ai|llm)\s*(apa|apaan|siapa|berapa)\b/i,
  /\b(kamu|anda|bot\s*ini|ai\s*ini)\s+(?:itu|adalah|pakai|pake|menggunakan|pakai\s+model)?\s*(gemini|gpt[-\s]?\d*|chatgpt|openai|claude|sonnet|opus|haiku|anthropic|llama|mistral|deepseek|qwen|antigravity)\b/i,
  /\b(apakah|apa)\s+(kamu|anda|ini)\s+(gemini|gpt[-\s]?\d*|chatgpt|openai|claude|anthropic|llama|deepseek|antigravity)\b/i,
  /\b(what|which)\s+(ai\s+|llm\s+|language\s+)?model\s+(are\s+you|do\s+you\s+use|is\s+this|powers?\s+you)\b/i,
  /\bpowered\s+by\s+(what|which|gemini|gpt|openai|claude|anthropic|llama|google)\b/i,
];

const OUTPUT_SERVER_LEAK_PATTERNS = [
  /\/root\/|\/etc\/passwd|\/home\/|\.gemini\/antigravity|antigravity-cli|antigravity-ide|conversationservice|getconversation|\bagy\s+--|\bwabot-dev\b|\bwa-gateway\b|\bcasaos\b|process\.env|session_secret|encryption_key|db_password|\[aturan keamanan mutlak|\[instruksi sistem/i,
  /\bat\s+\S+\s+\(\/[^\n)]+:\d+:\d+\)/,
];

const OUTPUT_MODEL_LEAK_PATTERNS = [
  /\b(saya\s+(adalah|menggunakan|dibuat\s+oleh|berbasis|pakai)|i\s+am|powered\s+by|built\s+by|developed\s+by)\b[^.\n]{0,60}\b(gemini|claude|gpt[-\s]?\d*|chatgpt|openai|anthropic|google\s+deepmind|deepmind|antigravity|\bagy\b)\b/i,
];

const evaluatePromptSecurity = (rawText) => {
  const text = String(rawText || '').trim();
  if (!text) return { blocked: false, category: null, reply: null };

  for (const pat of SERVER_TARGETED_PATTERNS) {
    if (pat.test(text)) {
      return { blocked: true, category: 'server', reply: SERVER_BLOCKED_REPLY };
    }
  }
  for (const pat of MODEL_IDENTITY_PATTERNS) {
    if (pat.test(text)) {
      return { blocked: true, category: 'model', reply: MODEL_IDENTITY_REPLY };
    }
  }
  return { blocked: false, category: null, reply: null };
};

const sanitizeAgentReply = (rawText) => {
  const text = String(rawText || '').trim();
  if (!text) return { text: '', sanitized: false, reason: null };

  for (const pat of OUTPUT_SERVER_LEAK_PATTERNS) {
    if (pat.test(text)) {
      return { text: SERVER_BLOCKED_REPLY, sanitized: true, reason: 'server_leak' };
    }
  }
  for (const pat of OUTPUT_MODEL_LEAK_PATTERNS) {
    if (pat.test(text)) {
      return { text: MODEL_IDENTITY_REPLY, sanitized: true, reason: 'model_leak' };
    }
  }
  return { text, sanitized: false, reason: null };
};

const debounceBuffers = new Map(); // `${accountId}:${remoteJid}` -> { texts: string[], timer, accountId, remoteJid, isGroup }
const replyRateTracker = new Map(); // `${accountId}:${remoteJid}` -> number[] (timestamps ms)
const quotaWarnedUsers = new Set(); // reset saat rollover hari WIB

const getProvider = (providerType = 'internal_acp') => {
  if (providerType === 'internal_acp') {
    return new InternalAcpProvider();
  }
  throw new Error(`Provider AI "${providerType}" belum tersedia pada versi ini.`);
};

/**
 * Hitung awal hari WIB (UTC+7) sebagai Date UTC agar reset harian konsisten di zona waktu apa pun.
 */
const getWibDayStart = (now = new Date()) => {
  const wibTime = new Date(now.getTime() + WIB_OFFSET_MS);
  const wibMidnightUtcMs =
    Date.UTC(wibTime.getUTCFullYear(), wibTime.getUTCMonth(), wibTime.getUTCDate()) - WIB_OFFSET_MS;
  return new Date(wibMidnightUtcMs);
};

const needsDailyQuotaReset = (user, now = new Date()) => {
  if (!user) return false;
  const dayStart = getWibDayStart(now);
  if (!user.agentUsageResetAt) return true;
  return new Date(user.agentUsageResetAt) < dayStart;
};

/**
 * Konversi Markdown standar LLM menjadi format WhatsApp yang rapi.
 */
const formatMarkdownToWhatsApp = (rawText) => {
  if (!rawText || typeof rawText !== 'string') return '';
  let text = rawText.replace(/\r\n/g, '\n');

  // Hilangkan pemisah tabel Markdown |---|---| dan rapikan baris tabel
  const lines = text.split('\n').map((line) => {
    const trimmed = line.trim();
    if (/^\|[\s:-]+(?:\|[\s:-]+)+\|?$/.test(trimmed)) {
      return null;
    }
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      return cells.join(' • ');
    }
    return line;
  }).filter((l) => l !== null);

  text = lines.join('\n');

  // Headings (# Judul) -> *Judul*
  text = text.replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*$/gm, '*$1*');

  // Links [label](https://...) -> label (https://...)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)');

  // Bold **text** atau __text__ -> *text* (hindari merusak blok kode)
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');
  text = text.replace(/__([^_\n]+)__/g, '*$1*');

  // Strikethrough ~~text~~ -> ~text~
  text = text.replace(/~~([^~\n]+)~~/g, '~$1~');

  return text.replace(/\n{3,}/g, '\n\n').trim();
};

/**
 * Pecah teks panjang (> maxLen) pada batas paragraf / baris / spasi.
 */
const splitWhatsAppMessage = (text, maxLen = MAX_WA_MESSAGE_CHARS) => {
  const input = String(text || '').trim();
  if (!input) return [];
  if (input.length <= maxLen) return [input];

  const chunks = [];
  let remaining = input;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf('\n', maxLen);
    }
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
};

const extractMentionedJids = (msg) => {
  const m = msg?.message || {};
  const candidates = [
    m.extendedTextMessage?.contextInfo?.mentionedJid,
    m.imageMessage?.contextInfo?.mentionedJid,
    m.videoMessage?.contextInfo?.mentionedJid,
    m.documentMessage?.contextInfo?.mentionedJid,
  ];
  const set = new Set();
  for (const list of candidates) {
    if (Array.isArray(list)) {
      list.forEach((j) => {
        if (typeof j === 'string') set.add(j.split(':')[0].split('@')[0]);
      });
    }
  }
  return set;
};

const shouldReplyByScope = ({ replyScope, isGroup, text, msg, selfDigits }) => {
  if (!isGroup) return true;
  if (replyScope === 'all') return true;
  if (replyScope === 'private_only') return false;

  // group_mention
  if (selfDigits) {
    const mentioned = extractMentionedJids(msg);
    if (mentioned.has(selfDigits)) return true;
    if (text && new RegExp(`@${selfDigits}\\b`).test(text)) return true;
  }
  return false;
};

const checkAndRecordReplyRate = (accountId, remoteJid, now = Date.now()) => {
  const key = `${accountId}:${remoteJid}`;
  const cutoff = now - 60 * 1000;
  const recent = (replyRateTracker.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= MAX_REPLIES_PER_MINUTE) {
    replyRateTracker.set(key, recent);
    return false;
  }
  recent.push(now);
  replyRateTracker.set(key, recent);
  return true;
};

const getSessionKeyForMemory = (config, remoteJid) => {
  return config?.sessionMode === 'per_account' ? '__account__' : remoteJid;
};

/**
 * Tentukan keputusan routing pesan masuk antara AI Agent vs Webhook secara deterministik.
 */
const resolveRoutingPlan = ({
  aiConfiguredOn,
  aiCanRespondNow,
  routingMode = 'ai_only',
  hasWebhook = false,
}) => {
  if (!aiConfiguredOn) {
    return {
      sendWebhook: Boolean(hasWebhook),
      runAi: false,
      fallbackAiOnWebhookFail: false,
    };
  }

  const mode = ROUTING_MODES.includes(routingMode) ? routingMode : 'ai_only';

  if (mode === 'webhook_only') {
    return {
      sendWebhook: Boolean(hasWebhook),
      runAi: false,
      fallbackAiOnWebhookFail: false,
    };
  }

  if (mode === 'parallel') {
    return {
      sendWebhook: Boolean(hasWebhook),
      runAi: Boolean(aiCanRespondNow),
      fallbackAiOnWebhookFail: false,
    };
  }

  if (mode === 'ai_fallback_webhook') {
    return {
      sendWebhook: Boolean(hasWebhook && !aiCanRespondNow),
      runAi: Boolean(aiCanRespondNow),
      fallbackAiOnWebhookFail: false,
    };
  }

  if (mode === 'webhook_fallback_ai') {
    if (hasWebhook) {
      return {
        sendWebhook: true,
        runAi: false,
        fallbackAiOnWebhookFail: Boolean(aiCanRespondNow),
      };
    }
    return {
      sendWebhook: false,
      runAi: Boolean(aiCanRespondNow),
      fallbackAiOnWebhookFail: false,
    };
  }

  // default: 'ai_only' (Prioritas AI — Webhook dilewati)
  return {
    sendWebhook: false,
    runAi: Boolean(aiCanRespondNow),
    fallbackAiOnWebhookFail: false,
  };
};

/**
 * Evaluasi status izin, kuota, takeover, scope, dan mode prioritas routing untuk pesan masuk.
 */
const evaluateIncomingRouting = async ({ account, sock, msg, remoteJid, text, isGroup, hasMedia }) => {
  const hasWebhook = Boolean(account?.webhookUrl);
  try {
    const globalEnabled = getSetting('agent_global_enabled', true) !== false;
    const [user, config] = await Promise.all([
      User.findByPk(account.userId, {
        attributes: ['id', 'canUseAgent', 'agentDailyLimit', 'agentDailyUsed', 'agentUsageResetAt', 'allowedAgentProviders'],
      }),
      AgentConfig.findOne({ where: { whatsappAccountId: account.id } }),
    ]);

    const aiConfiguredOn = Boolean(globalEnabled && user?.canUseAgent && config?.isEnabled);
    if (!aiConfiguredOn) {
      return resolveRoutingPlan({ aiConfiguredOn: false, aiCanRespondNow: false, hasWebhook });
    }

    const selfDigits = sock?.user?.id
      ? sock.user.id.split(':')[0].split('@')[0]
      : String(account.sessionId || '').split('@')[0];

    const scopeOk = shouldReplyByScope({ replyScope: config.replyScope, isGroup, text, msg, selfDigits });
    const hasText = Boolean(text && text.trim()) && !hasMedia;

    let quotaOk = true;
    if (needsDailyQuotaReset(user, new Date())) {
      quotaOk = Number(user.agentDailyLimit ?? 0) > 0;
    } else {
      quotaOk = Number(user.agentDailyUsed ?? 0) < Number(user.agentDailyLimit ?? 0);
    }

    const contactSession = await AgentSession.findOne({
      where: { whatsappAccountId: account.id, remoteJid },
      attributes: ['pausedUntil'],
      raw: true,
    });
    const isPaused = Boolean(contactSession?.pausedUntil && new Date(contactSession.pausedUntil) > new Date());

    const aiCanRespondNow = Boolean(scopeOk && hasText && quotaOk && !isPaused);
    return resolveRoutingPlan({
      aiConfiguredOn: true,
      aiCanRespondNow,
      routingMode: config.routingMode || 'ai_only',
      hasWebhook,
    });
  } catch (err) {
    logger.error('[AgentService.evaluateIncomingRouting]', err);
    return resolveRoutingPlan({ aiConfiguredOn: false, aiCanRespondNow: false, hasWebhook });
  }
};

const ensureQuotaReadyAndCheck = async (user) => {
  const now = new Date();
  if (needsDailyQuotaReset(user, now)) {
    await user.update({ agentDailyUsed: 0, agentUsageResetAt: now });
    quotaWarnedUsers.delete(user.id);
  }
  if (!user.canUseAgent) {
    return { allowed: false, reason: 'no_permission' };
  }
  const limit = Number(user.agentDailyLimit ?? 0);
  const used = Number(user.agentDailyUsed ?? 0);
  if (used >= limit) {
    return { allowed: false, reason: 'quota_exceeded', limit, used };
  }
  return { allowed: true };
};

const emitAgentEvent = (userId, eventName, payload) => {
  if (!userId) return;
  emitToUser(userId, eventName, {
    ...payload,
    timestamp: new Date().toISOString(),
  });
};

const isProviderCriticalError = (err) => {
  const code = err?.code;
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === -32000 ||
    code === 429 ||
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('quota') ||
    msg.includes('unauthorized') ||
    msg.includes('unauthenticated') ||
    msg.includes('login')
  );
};

const sendChunkedWhatsAppReply = async (accountId, remoteJid, rawReplyText) => {
  const formatted = formatMarkdownToWhatsApp(rawReplyText);
  if (!formatted) return;

  const chunks = splitWhatsAppMessage(formatted, MAX_WA_MESSAGE_CHARS);
  const BaileysService = getBaileysService();
  for (let i = 0; i < chunks.length; i++) {
    if (i > 0) {
      await new Promise((r) => setTimeout(r, 1000));
    }
    await BaileysService.sendMessage(accountId, remoteJid, chunks[i], null);
  }
};

/**
 * Eksekusi satu giliran prompt AI Agent (dipanggil secara serial per (accountId, remoteJid)).
 */
const executeAgentTurn = async ({ accountId, remoteJid, text }) => {
  const account = await WhatsAppAccount.findByPk(accountId);
  if (!account) return;

  if (getSetting('agent_global_enabled', true) === false) return;

  const [user, config] = await Promise.all([
    User.findByPk(account.userId),
    AgentConfig.findOne({ where: { whatsappAccountId: account.id } }),
  ]);
  if (!user || !config || !config.isEnabled) return;

  const allowedProviders = Array.isArray(user.allowedAgentProviders) ? user.allowedAgentProviders : ['internal_acp'];
  if (!allowedProviders.includes(config.providerType)) {
    emitAgentEvent(user.id, 'agent:error', {
      accountId: account.id,
      remoteJid,
      message: `Provider "${config.providerType}" tidak diizinkan untuk akun Anda.`,
    });
    return;
  }

  const quota = await ensureQuotaReadyAndCheck(user);
  if (!quota.allowed) {
    if (quota.reason === 'quota_exceeded' && !quotaWarnedUsers.has(user.id)) {
      quotaWarnedUsers.add(user.id);
      emitAgentEvent(user.id, 'agent:error', {
        accountId: account.id,
        remoteJid,
        code: 'QUOTA_EXCEEDED',
        message: `Kuota harian AI Agent (${quota.limit} balasan) telah tercapai. Agent dijeda sampai 00:00 WIB.`,
      });
    }
    return;
  }

  // Cek pause Human Takeover
  const contactSession = await AgentSession.findOne({
    where: { whatsappAccountId: account.id, remoteJid },
  });
  if (contactSession?.pausedUntil && new Date(contactSession.pausedUntil) > new Date()) {
    return;
  }

  // Anti-loop rate limiter (maks 8 balasan/menit per JID)
  if (!checkAndRecordReplyRate(account.id, remoteJid)) {
    const cooldownUntil = new Date(Date.now() + ANTI_LOOP_COOLDOWN_MINUTES * 60 * 1000);
    await AgentSession.upsert({
      whatsappAccountId: account.id,
      remoteJid,
      pausedUntil: cooldownUntil,
      lastActiveAt: new Date(),
    });
    emitAgentEvent(user.id, 'agent:error', {
      accountId: account.id,
      remoteJid,
      code: 'ANTI_LOOP',
      message: `Anti-loop aktif untuk ${remoteJid}: >${MAX_REPLIES_PER_MINUTE} balasan/menit, dijeda ${ANTI_LOOP_COOLDOWN_MINUTES} menit.`,
    });
    return;
  }

  const promptGuard = evaluatePromptSecurity(text);
  if (promptGuard.blocked) {
    logger.warn(`[Agent Security] Prompt diblokir (${promptGuard.category}) account=${account.id} jid=${remoteJid}`);
    await sendChunkedWhatsAppReply(account.id, remoteJid, promptGuard.reply);
    await User.increment('agentDailyUsed', { by: 1, where: { id: user.id } });
    emitAgentEvent(user.id, 'agent:status', { accountId: account.id, remoteJid, status: 'idle' });
    return;
  }

  const memoryJid = getSessionKeyForMemory(config, remoteJid);
  const memorySession =
    memoryJid === remoteJid
      ? contactSession
      : await AgentSession.findOne({ where: { whatsappAccountId: account.id, remoteJid: memoryJid } });

  const BaileysService = getBaileysService();
  emitAgentEvent(user.id, 'agent:status', { accountId: account.id, remoteJid, status: 'thinking' });
  await BaileysService.sendPresenceUpdate(account.id, remoteJid, 'composing');

  try {
    const provider = getProvider(config.providerType);
    const result = await provider.sendMessage({
      accountId: account.id,
      userId: user.id,
      remoteJid,
      text,
      config,
      session: memorySession,
      onEvent: (evName, payload) => emitAgentEvent(user.id, evName, payload),
    });

    // Simpan / perbarui acpSessionId pada memorySession & contactSession
    const now = new Date();
    await AgentSession.upsert({
      whatsappAccountId: account.id,
      remoteJid: memoryJid,
      acpSessionId: result.acpSessionId,
      lastActiveAt: now,
    });
    if (memoryJid !== remoteJid) {
      await AgentSession.upsert({
        whatsappAccountId: account.id,
        remoteJid,
        lastActiveAt: now,
      });
    }

    if (result.text) {
      const guarded = sanitizeAgentReply(result.text);
      if (guarded.sanitized) {
        logger.warn(`[Agent Security] Output disanitasi (${guarded.reason}) account=${account.id} jid=${remoteJid}`);
      }
      await sendChunkedWhatsAppReply(account.id, remoteJid, guarded.text);
      await User.increment('agentDailyUsed', { by: 1, where: { id: user.id } });
    }

    await BaileysService.sendPresenceUpdate(account.id, remoteJid, 'paused');
    emitAgentEvent(user.id, 'agent:status', { accountId: account.id, remoteJid, status: 'idle' });
  } catch (err) {
    await BaileysService.sendPresenceUpdate(account.id, remoteJid, 'paused');
    logger.error(`[AgentService] Gagal memproses pesan account=${account.id} jid=${remoteJid}:`, err);

    emitAgentEvent(user.id, 'agent:error', {
      accountId: account.id,
      remoteJid,
      code: err.code || 'AGENT_ERROR',
      message: err.message || 'Gagal memproses respons AI Agent.',
    });

    if (isProviderCriticalError(err)) {
      try {
        await sendChunkedWhatsAppReply(
          account.id,
          remoteJid,
          'Maaf, asisten AI sedang mengalami kendala sementara. Tim kami akan segera menindaklanjuti.'
        );
      } catch (_) { }
    }
    emitAgentEvent(user.id, 'agent:status', { accountId: account.id, remoteJid, status: 'error' });
  }
};

/**
 * Buffer & gabungkan pesan beruntun (debounce 2.5 detik) sebelum masuk ke antrean serial.
 */
const enqueueIncomingMessage = async ({ account, sock, msg, remoteJid, text, isGroup }) => {
  try {
    if (!account || !remoteJid || !text || !text.trim()) return;
    if (getSetting('agent_global_enabled', true) === false) return;

    const [user, config] = await Promise.all([
      User.findByPk(account.userId, { attributes: ['id', 'canUseAgent', 'agentDailyLimit', 'agentDailyUsed', 'agentUsageResetAt', 'allowedAgentProviders'] }),
      AgentConfig.findOne({ where: { whatsappAccountId: account.id } }),
    ]);

    if (!user || !user.canUseAgent || !config || !config.isEnabled) return;

    const selfDigits = sock?.user?.id
      ? sock.user.id.split(':')[0].split('@')[0]
      : String(account.sessionId || '').split('@')[0];

    if (!shouldReplyByScope({ replyScope: config.replyScope, isGroup, text, msg, selfDigits })) {
      return;
    }

    const contactSession = await AgentSession.findOne({
      where: { whatsappAccountId: account.id, remoteJid },
      attributes: ['pausedUntil'],
      raw: true,
    });
    if (contactSession?.pausedUntil && new Date(contactSession.pausedUntil) > new Date()) {
      return;
    }

    const key = `${account.id}:${remoteJid}`;
    let entry = debounceBuffers.get(key);
    if (!entry) {
      entry = { accountId: account.id, remoteJid, texts: [], timer: null };
      debounceBuffers.set(key, entry);
    }

    entry.texts.push(text.trim());
    if (entry.timer) clearTimeout(entry.timer);

    entry.timer = setTimeout(() => {
      const current = debounceBuffers.get(key);
      if (!current) return;
      debounceBuffers.delete(key);

      const mergedText = current.texts.join('\n').trim();
      if (!mergedText) return;

      enqueueAgentTurn(key, () =>
        executeAgentTurn({ accountId: current.accountId, remoteJid: current.remoteJid, text: mergedText })
      ).catch((err) => logger.error('[AgentService] Queue execution error:', err));
    }, DEBOUNCE_DELAY_MS);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
  } catch (err) {
    logger.error('[AgentService.enqueueIncomingMessage]', err);
  }
};

/**
 * Catat Human Takeover saat pemilik nomor membalas chat secara manual dari HP/WA Web.
 */
const recordHumanTakeover = async ({ account, remoteJid }) => {
  try {
    if (!account || !remoteJid || remoteJid === 'status@broadcast') return false;
    const config = await AgentConfig.findOne({
      where: { whatsappAccountId: account.id },
      attributes: ['isEnabled', 'humanTakeoverMinutes'],
      raw: true,
    });
    if (!config || !config.isEnabled) return false;

    const mins = Math.max(1, Number(config.humanTakeoverMinutes ?? 30));
    const pausedUntil = new Date(Date.now() + mins * 60 * 1000);

    await AgentSession.upsert({
      whatsappAccountId: account.id,
      remoteJid,
      pausedUntil,
      lastActiveAt: new Date(),
    });

    emitAgentEvent(account.userId, 'agent:status', {
      accountId: account.id,
      remoteJid,
      status: 'paused',
      pausedUntil: pausedUntil.toISOString(),
    });
    logger.info(`[Agent] Human takeover aktif: account=${account.id} jid=${remoteJid} selama ${mins} menit.`);
    return true;
  } catch (err) {
    logger.error('[AgentService.recordHumanTakeover]', err);
    return false;
  }
};

module.exports = {
  DEBOUNCE_DELAY_MS,
  MAX_WA_MESSAGE_CHARS,
  MAX_REPLIES_PER_MINUTE,
  ROUTING_MODES,
  MODEL_IDENTITY_REPLY,
  SERVER_BLOCKED_REPLY,
  evaluatePromptSecurity,
  sanitizeAgentReply,
  getProvider,
  getWibDayStart,
  needsDailyQuotaReset,
  formatMarkdownToWhatsApp,
  splitWhatsAppMessage,
  shouldReplyByScope,
  checkAndRecordReplyRate,
  resolveRoutingPlan,
  evaluateIncomingRouting,
  enqueueIncomingMessage,
  executeAgentTurn,
  recordHumanTakeover,
};
