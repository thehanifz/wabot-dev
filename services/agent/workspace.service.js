'use strict';

const fs = require('fs');
const path = require('path');

const WORKSPACES_ROOT = path.resolve(__dirname, '..', '..', 'workspaces');
const KNOWLEDGE_ALLOWED_EXTS = new Set(['.txt', '.md', '.pdf', '.csv']);
const KNOWLEDGE_MAX_FILES = 30;
const MODEL_IDENTITY_RESPONSE = 'Saya menggunakan model AI custom yang dikhususkan untuk layanan WA-Bot.';

const assertPositiveInt = (val, label) => {
  const num = Number(val);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${label} tidak valid.`);
  }
  return num;
};

/**
 * Resolve path terisolasi untuk satu WhatsAppAccount: ./workspaces/u_<userId>/wa_<accountId>
 */
const getWorkspaceDir = (userId, accountId) => {
  const uid = assertPositiveInt(userId, 'userId');
  const aid = assertPositiveInt(accountId, 'accountId');
  return path.join(WORKSPACES_ROOT, `u_${uid}`, `wa_${aid}`);
};

const getKnowledgeDir = (workspaceDir) => path.join(workspaceDir, 'knowledge');

const safeRealpath = (targetPath) => {
  if (fs.existsSync(targetPath)) {
    return fs.realpathSync(targetPath);
  }
  const parent = path.dirname(targetPath);
  const base = path.basename(targetPath);
  if (fs.existsSync(parent)) {
    return path.join(fs.realpathSync(parent), base);
  }
  return path.resolve(targetPath);
};

/**
 * Pastikan targetPath berada strictly di dalam workspaceDir (anti path-traversal & symlink escape).
 */
const isPathInsideWorkspace = (workspaceDir, candidatePath) => {
  if (!workspaceDir || !candidatePath || typeof candidatePath !== 'string') return false;
  try {
    const resolvedRoot = safeRealpath(path.resolve(workspaceDir));
    const resolvedTarget = path.isAbsolute(candidatePath)
      ? safeRealpath(candidatePath)
      : safeRealpath(path.resolve(workspaceDir, candidatePath));

    if (resolvedTarget === resolvedRoot) return true;
    return resolvedTarget.startsWith(resolvedRoot + path.sep);
  } catch (_) {
    return false;
  }
};

/**
 * Blokir path konfigurasi tersembunyi internal agar agent tidak bisa membaca/mengubahnya.
 */
const isProtectedWorkspaceSubpath = (workspaceDir, candidatePath) => {
  if (!candidatePath) return false;
  try {
    const resolvedRoot = safeRealpath(path.resolve(workspaceDir));
    const resolvedTarget = path.isAbsolute(candidatePath)
      ? safeRealpath(candidatePath)
      : safeRealpath(path.resolve(workspaceDir, candidatePath));
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return true;
    const segments = rel.split(path.sep);
    return segments.some((seg) => seg === '.gemini' || seg === '.env' || seg.startsWith('.env.'));
  } catch (_) {
    return true;
  }
};

const isPathInsideKnowledgeDir = (workspaceDir, candidatePath) => {
  if (!workspaceDir || !candidatePath || typeof candidatePath !== 'string') return false;
  try {
    const resolvedWorkspace = safeRealpath(path.resolve(workspaceDir));
    const resolvedKnowledge = safeRealpath(getKnowledgeDir(resolvedWorkspace));
    const resolvedTarget = path.isAbsolute(candidatePath)
      ? safeRealpath(candidatePath)
      : safeRealpath(path.resolve(resolvedWorkspace, candidatePath));

    if (resolvedTarget === resolvedKnowledge) return true;
    return resolvedTarget.startsWith(resolvedKnowledge + path.sep);
  } catch (_) {
    return false;
  }
};

/**
 * Buat direktori workspace terisolasi beserta folder knowledge/ dan panduan lokal.
 */
const ensureWorkspace = (userId, accountId, systemPrompt = '') => {
  const workspaceDir = getWorkspaceDir(userId, accountId);
  const knowledgeDir = getKnowledgeDir(workspaceDir);
  fs.mkdirSync(knowledgeDir, { recursive: true });

  const trimmedPrompt = typeof systemPrompt === 'string' ? systemPrompt.trim() : '';
  const readmeLines = [
    '# Workspace AI Agent WhatsApp',
    '',
    '- Folder `knowledge/` berisi dokumen referensi yang diunggah pemilik nomor.',
    '- Hanya baca file di dalam subfolder `knowledge/` jika relevan untuk menjawab pertanyaan.',
    '- DILARANG keras mengakses, membaca, menanyakan, atau menyebut sistem host, direktori server, file di luar `knowledge/`, CLI, atau metadata sesi internal.',
    `- Jika ditanya menggunakan model AI apa, jawab: "${MODEL_IDENTITY_RESPONSE}"`,
  ];
  if (trimmedPrompt) {
    readmeLines.push('', '## Instruksi Persona', trimmedPrompt);
  }
  fs.writeFileSync(path.join(workspaceDir, 'AGENT_INSTRUCTIONS.md'), readmeLines.join('\n') + '\n', 'utf8');

  return { workspaceDir, knowledgeDir };
};

const listKnowledgeFiles = (userId, accountId) => {
  const workspaceDir = getWorkspaceDir(userId, accountId);
  const knowledgeDir = getKnowledgeDir(workspaceDir);
  if (!fs.existsSync(knowledgeDir)) return [];

  return fs.readdirSync(knowledgeDir)
    .filter((name) => {
      if (name.startsWith('.')) return false;
      const ext = path.extname(name).toLowerCase();
      return KNOWLEDGE_ALLOWED_EXTS.has(ext);
    })
    .map((name) => {
      const fullPath = path.join(knowledgeDir, name);
      const stat = fs.statSync(fullPath);
      return {
        name,
        size: stat.size,
        ext: path.extname(name).toLowerCase(),
        updatedAt: stat.mtime,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
};

const saveKnowledgeFile = (userId, accountId, originalName, buffer) => {
  const { knowledgeDir } = ensureWorkspace(userId, accountId);
  const existing = listKnowledgeFiles(userId, accountId);
  if (existing.length >= KNOWLEDGE_MAX_FILES) {
    throw new Error(`Maksimal ${KNOWLEDGE_MAX_FILES} file knowledge base per device.`);
  }

  const ext = path.extname(originalName || '').toLowerCase();
  if (!KNOWLEDGE_ALLOWED_EXTS.has(ext)) {
    throw new Error('Format knowledge base hanya mendukung .txt, .md, .pdf, atau .csv.');
  }

  const rawBase = path.basename(originalName || 'doc', ext)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'knowledge';
  const safeName = `${Date.now()}-${rawBase}${ext}`;
  const targetPath = path.join(knowledgeDir, safeName);

  if (!isPathInsideWorkspace(knowledgeDir, targetPath)) {
    throw new Error('Nama file tidak valid.');
  }

  fs.writeFileSync(targetPath, buffer);
  return safeName;
};

const deleteKnowledgeFile = (userId, accountId, filename) => {
  if (!filename || typeof filename !== 'string') return false;
  if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    throw new Error('Nama file tidak valid.');
  }
  const workspaceDir = getWorkspaceDir(userId, accountId);
  const knowledgeDir = getKnowledgeDir(workspaceDir);
  const targetPath = path.join(knowledgeDir, path.basename(filename));
  if (!isPathInsideWorkspace(knowledgeDir, targetPath)) {
    throw new Error('Akses file ditolak.');
  }
  if (!fs.existsSync(targetPath)) return false;
  fs.unlinkSync(targetPath);
  return true;
};

/**
 * Bangun konfigurasi MCP stdio untuk Google Sheets tanpa menulis kredensial ke disk workspace.
 */
const buildMcpServersConfig = (agentConfig) => {
  if (!agentConfig || typeof agentConfig.getDecryptedMcpConfig !== 'function') return [];
  const mcp = agentConfig.getDecryptedMcpConfig();
  if (!mcp || !mcp.spreadsheetId || !mcp.serviceAccountJson) return [];

  const allowedTools = Array.isArray(agentConfig.allowedTools) ? agentConfig.allowedTools : [];
  const serverScript = path.resolve(__dirname, 'sheets-mcp-server.js');
  if (!fs.existsSync(serverScript)) return [];

  return [
    {
      name: 'google_sheets',
      command: process.execPath,
      args: [serverScript],
      env: [
        { name: 'WABOT_SHEETS_SPREADSHEET_ID', value: String(mcp.spreadsheetId) },
        {
          name: 'WABOT_SHEETS_CREDENTIALS_JSON',
          value: typeof mcp.serviceAccountJson === 'string'
            ? mcp.serviceAccountJson
            : JSON.stringify(mcp.serviceAccountJson),
        },
        { name: 'WABOT_SHEETS_ALLOWED_TOOLS', value: JSON.stringify(allowedTools) },
      ],
    },
  ];
};

module.exports = {
  WORKSPACES_ROOT,
  KNOWLEDGE_ALLOWED_EXTS,
  KNOWLEDGE_MAX_FILES,
  getWorkspaceDir,
  getKnowledgeDir,
  isPathInsideWorkspace,
  isPathInsideKnowledgeDir,
  isProtectedWorkspaceSubpath,
  MODEL_IDENTITY_RESPONSE,
  ensureWorkspace,
  listKnowledgeFiles,
  saveKnowledgeFile,
  deleteKnowledgeFile,
  buildMcpServersConfig,
};
