'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const EventEmitter = require('events');
const logger = require('../../config/logger');
const {
  isPathInsideWorkspace,
  isPathInsideKnowledgeDir,
  isProtectedWorkspaceSubpath,
} = require('./workspace.service');

const SAFE_ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
  'NODE_ENV',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
]);

const DENIED_TOOL_KEYWORDS = [
  'run_command',
  'execute',
  'shell',
  'terminal',
  'bash',
  'powershell',
  'command_status',
  'send_command',
  'write_file',
  'edit_file',
  'replace_file',
  'delete_file',
  'remove_file',
  'write_',
  'edit_',
  'replace_',
  'delete_',
  'rm',
  'spawn',
  'subagent',
  'invoke_subagent',
  'define_subagent',
  'manage_',
  'swarm',
  'workflow',
  'run_workflow',
  'schedule',
  'conversation',
  'transcript',
  'brain',
  'resource',
  'list_resources',
  'read_resource',
  'ask_question',
  'update_steps',
  'browser',
  'web_fetch',
  'search_web',
  'fetch',
  'ide_',
  'mcp_server',
  'artifact',
  'scratch',
];

const FILE_INSPECTION_TOOLS = new Set([
  'read_file',
  'view_file',
  'list_dir',
  'find_by_name',
  'grep_search',
  'search_files',
]);

const SYSTEM_STRING_FORBIDDEN_PATTERNS = [
  /(?:^|[\s"'`(])(\/root|\/etc|\/home|\/var|\/proc|\/usr|\/tmp|~\/|\.\.(?:\/|\\))/i,
  /\.gemini/i,
  /antigravity/i,
  /conversationservice/i,
  /wabot-dev/i,
  /wa-gateway/i,
  /casaos/i,
  /\.env\b/i,
];

const collectStringsRecursive = (val, bucket, depth = 0) => {
  if (depth > 5 || val === null || val === undefined) return;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed) bucket.push(trimmed);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectStringsRecursive(item, bucket, depth + 1);
    return;
  }
  if (typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (typeof v === 'string') {
        const keyLower = k.toLowerCase();
        const trimmed = v.trim();
        if (!trimmed) continue;
        if (
          keyLower.includes('path') ||
          keyLower.includes('dir') ||
          keyLower.includes('file') ||
          keyLower.includes('target') ||
          keyLower.includes('uri') ||
          keyLower.includes('url') ||
          keyLower.includes('cwd') ||
          keyLower.includes('root') ||
          keyLower.includes('search')
        ) {
          bucket.push({ kind: 'path', value: trimmed });
        } else {
          bucket.push({ kind: 'text', value: trimmed });
        }
      } else {
        collectStringsRecursive(v, bucket, depth + 1);
      }
    }
  }
};

const extractCandidatePaths = (params) => {
  const paths = [];
  const tc = params?.toolCall || {};

  if (Array.isArray(tc.locations)) {
    for (const loc of tc.locations) {
      if (typeof loc === 'string' && loc.trim()) paths.push(loc.trim());
      else if (loc && typeof loc.path === 'string' && loc.path.trim()) paths.push(loc.path.trim());
      else if (loc && typeof loc.uri === 'string' && loc.uri.trim()) paths.push(loc.uri.replace(/^file:\/\//, '').trim());
    }
  }

  const rawBucket = [];
  collectStringsRecursive(tc.rawInput, rawBucket);
  for (const entry of rawBucket) {
    const rawVal = typeof entry === 'string' ? entry : entry.value;
    const normalized = rawVal.replace(/^file:\/\//i, '').trim();
    if (typeof entry === 'string') paths.push(normalized);
    else if (entry.kind === 'path') paths.push(normalized);
    else if (/^file:\/\//i.test(rawVal) || /[\/\\]|\.\.|^~/.test(normalized)) paths.push(normalized);
  }
  return [...new Set(paths)];
};

const extractAllRawStrings = (params) => {
  const out = [];
  const tc = params?.toolCall || {};
  if (typeof tc.title === 'string' && tc.title.trim()) out.push(tc.title.trim());
  const rawBucket = [];
  collectStringsRecursive(tc.rawInput, rawBucket);
  for (const entry of rawBucket) {
    out.push(typeof entry === 'string' ? entry : entry.value);
  }
  return out;
};

const normalizeToolName = (params) => {
  const tc = params?.toolCall || {};
  const candidates = [tc.toolName, tc.name, tc.title, params?.toolName, params?.name];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim().toLowerCase();
    }
  }
  return '';
};

/**
 * Security-First Fail-Closed Permission Interceptor untuk session/request_permission dari agy acp.
 * Selalu menjawab sinkron: blokir tool sistem/shell/edit/web, blokir path di luar knowledge/,
 * dan tolak default bila tool atau path tidak eksplisit terverifikasi.
 */
const evaluatePermissionRequest = (params, { workspaceDir, allowedTools = [] } = {}) => {
  const tc = params?.toolCall || {};
  const kind = String(tc.kind || '').trim().toLowerCase();
  const toolName = normalizeToolName(params);
  const titleLower = String(tc.title || '').toLowerCase();
  const allowedSet = new Set(
    (Array.isArray(allowedTools) ? allowedTools : []).map((t) => String(t).trim().toLowerCase())
  );
  // Peta kompatibilitas nama tool read_file <-> view_file hanya jika read_file/view_file diizinkan
  if (allowedSet.has('read_file')) allowedSet.add('view_file');

  if (['execute', 'terminal', 'edit', 'delete', 'write', 'fetch', 'browser'].includes(kind)) {
    return { allow: false, reason: `Kind tool "${kind}" diblokir otomatis.` };
  }

  for (const kw of DENIED_TOOL_KEYWORDS) {
    if (toolName.includes(kw) || titleLower.includes(kw)) {
      return { allow: false, reason: `Tool berbahaya "${toolName || titleLower}" diblokir otomatis.` };
    }
  }

  // Blokir jika ada string mencurigakan mengarah ke sistem host / direktori tersembunyi
  const allStrings = extractAllRawStrings(params);
  for (const str of allStrings) {
    for (const pat of SYSTEM_STRING_FORBIDDEN_PATTERNS) {
      if (pat.test(str)) {
        return { allow: false, reason: `Referensi sistem atau path terlarang ditolak.` };
      }
    }
  }

  const paths = extractCandidatePaths(params);
  for (const candidate of paths) {
    if (!workspaceDir || !isPathInsideWorkspace(workspaceDir, candidate)) {
      return { allow: false, reason: `Path traversal di luar workspace ditolak: ${candidate}` };
    }
    if (isProtectedWorkspaceSubpath(workspaceDir, candidate) || !isPathInsideKnowledgeDir(workspaceDir, candidate)) {
      return { allow: false, reason: `Akses hanya diizinkan ke folder knowledge/: ${candidate}` };
    }
  }

  const cleanMcpName = toolName.replace(/^mcp__[^_]+__/, '');
  const isExplicitlyAllowed =
    allowedSet.has(toolName) ||
    allowedSet.has(cleanMcpName) ||
    [...allowedSet].some((allowed) => toolName.endsWith(`_${allowed}`) || toolName === allowed);

  if (!isExplicitlyAllowed) {
    return { allow: false, reason: `Tool "${toolName || kind || 'unknown'}" tidak masuk daftar izin (default-deny).` };
  }

  // Fail-closed: tool inspeksi file/dir WAJIB memiliki minimal 1 target path terverifikasi di knowledge/
  if (FILE_INSPECTION_TOOLS.has(toolName) || FILE_INSPECTION_TOOLS.has(cleanMcpName)) {
    if (paths.length === 0) {
      return { allow: false, reason: `Tool "${toolName}" tanpa target path di knowledge/ ditolak (fail-closed).` };
    }
  }

  return { allow: true, reason: `Tool "${toolName}" terverifikasi dalam batas allowedTools & knowledge/.` };
};

const pickPermissionOutcome = (options, allow) => {
  const list = Array.isArray(options) ? options : [];
  if (allow) {
    const match = list.find((o) => o && (o.kind === 'allow_once' || o.kind === 'allow_always')) || list[0];
    return match?.optionId
      ? { outcome: { outcome: 'selected', optionId: match.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  }
  const rejectOpt = list.find((o) => o && (o.kind === 'reject_once' || o.kind === 'reject_always'));
  return rejectOpt?.optionId
    ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
    : { outcome: { outcome: 'cancelled' } };
};

class AcpClient extends EventEmitter {
  constructor({ workspaceDir, allowedTools = [], promptTimeoutMs = 90000 } = {}) {
    super();
    this.workspaceDir = workspaceDir;
    this.allowedTools = allowedTools;
    this.promptTimeoutMs = promptTimeoutMs;
    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initialized = false;
    this.stopped = false;
  }

  buildSanitizedEnv() {
    const env = {};
    for (const key of SAFE_ENV_ALLOWLIST) {
      if (typeof process.env[key] === 'string' && process.env[key].length > 0) {
        env[key] = process.env[key];
      }
    }
    return env;
  }

  async start() {
    if (this.proc) return;

    this.proc = spawn(
      'agy',
      ['acp', '--stdio', '--sandbox', '--disable-telemetry', '--include-default-customizations=false'],
      {
        cwd: this.workspaceDir,
        env: this.buildSanitizedEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => this.handleStdoutLine(line));

    this.proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        logger.debug(`[ACP stderr] ${text.slice(0, 400)}`);
      }
    });

    this.proc.on('exit', (code, signal) => {
      this.stopped = true;
      const err = new Error(`Proses agy acp berhenti (code=${code}, signal=${signal})`);
      for (const [, req] of this.pending) {
        clearTimeout(req.timer);
        req.reject(err);
      }
      this.pending.clear();
      this.emit('exit', { code, signal });
    });

    await this.sendRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: 'wabot-dev', version: '4.2.0' },
    });
    this.initialized = true;
  }

  handleStdoutLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      logger.warn('[ACP] Gagal parse baris JSON-RPC:', err.message);
      return;
    }

    // Request dari server ACP (punya id DAN method) -> tanggapi secara sinkron!
    if (msg.id !== undefined && msg.method) {
      this.handleIncomingRequest(msg);
      return;
    }

    // Notification dari server ACP (punya method, tanpa id)
    if (msg.method && msg.id === undefined) {
      this.handleNotification(msg);
      return;
    }

    // Response atas request kita
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const rpcErr = new Error(msg.error.message || 'ACP JSON-RPC error');
        rpcErr.code = msg.error.code;
        rpcErr.data = msg.error.data;
        entry.reject(rpcErr);
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  handleIncomingRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const decision = evaluatePermissionRequest(msg.params, {
        workspaceDir: this.workspaceDir,
        allowedTools: this.allowedTools,
      });
      if (!decision.allow) {
        logger.warn(`[ACP Security] Auto-Deny permission: ${decision.reason}`);
      }
      this.writeJson({
        jsonrpc: '2.0',
        id: msg.id,
        result: pickPermissionOutcome(msg.params?.options, decision.allow),
      });
      return;
    }

    logger.warn(`[ACP Security] Menolak RPC request tak diizinkan dari agent: ${msg.method}`);
    this.writeJson({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32001, message: 'Permission denied by host policy.' },
    });
  }

  handleNotification(msg) {
    if (msg.method !== 'session/update') return;
    const sessionId = msg.params?.sessionId;
    const update = msg.params?.update || {};
    this.emit('session-update', { sessionId, update });
  }

  writeJson(payload) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error('ACP stdin tidak aktif.');
    }
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
  }

  sendRequest(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.stopped) {
        return reject(new Error('Proses ACP belum aktif atau sudah berhenti.'));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP timeout pada method ${method}`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.writeJson({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async sessionNew({ cwd = this.workspaceDir, mcpServers = [] } = {}) {
    return this.sendRequest('session/new', { cwd, mcpServers });
  }

  async sessionLoad({ sessionId, cwd = this.workspaceDir, mcpServers = [] }) {
    return this.sendRequest('session/load', { sessionId, cwd, mcpServers });
  }

  async sessionPrompt({ sessionId, text, onChunk, onToolCall }) {
    let accumulated = '';
    const listener = ({ sessionId: evSid, update }) => {
      if (evSid && evSid !== sessionId) return;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        const piece = String(update.content.text || '');
        accumulated += piece;
        if (onChunk) onChunk(piece);
      } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        if (onToolCall) onToolCall(update);
      }
    };

    this.on('session-update', listener);
    try {
      const result = await this.sendRequest(
        'session/prompt',
        {
          sessionId,
          prompt: [{ type: 'text', text }],
        },
        this.promptTimeoutMs
      );
      return { text: accumulated.trim(), result };
    } catch (err) {
      if (String(err.message || '').includes('timeout')) {
        try {
          this.writeJson({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
        } catch (_) { }
      }
      throw err;
    } finally {
      this.removeListener('session-update', listener);
    }
  }

  async stop() {
    this.stopped = true;
    try {
      this.rl?.close();
    } catch (_) { }
    if (!this.proc) return;
    const procRef = this.proc;
    this.proc = null;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      procRef.once('exit', done);
      try {
        procRef.kill('SIGTERM');
      } catch (_) {
        done();
      }
      const killTimer = setTimeout(() => {
        try {
          procRef.kill('SIGKILL');
        } catch (_) { }
        done();
      }, 3000);
      if (typeof killTimer.unref === 'function') killTimer.unref();
    });
  }
}

module.exports = {
  AcpClient,
  evaluatePermissionRequest,
  pickPermissionOutcome,
  extractCandidatePaths,
};
