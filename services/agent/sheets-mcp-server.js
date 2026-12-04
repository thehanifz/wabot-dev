#!/usr/bin/env node
'use strict';

/**
 * Local stdio MCP Server untuk Google Sheets (v4.2.0).
 * Berkomunikasi via JSON-RPC 2.0 (stdin/stdout) memakai Service Account JSON
 * yang disuntikkan lewat env in-memory tanpa menyentuh file disk workspace.
 */
const crypto = require('crypto');
const readline = require('readline');
const axios = require('axios');
const { validateWebhookUrl } = require('../url-validator.service');

const SPREADSHEET_ID = (process.env.WABOT_SHEETS_SPREADSHEET_ID || '').trim();
const CREDENTIALS_RAW = process.env.WABOT_SHEETS_CREDENTIALS_JSON || '';
let ALLOWED_TOOLS = [];
try {
  const parsed = JSON.parse(process.env.WABOT_SHEETS_ALLOWED_TOOLS || '[]');
  if (Array.isArray(parsed)) ALLOWED_TOOLS = parsed.map((t) => String(t).trim());
} catch (_) {
  ALLOWED_TOOLS = [];
}

const allowedSet = new Set(ALLOWED_TOOLS);
let cachedToken = null;
let cachedTokenExpiresAt = 0;

const base64UrlEncode = (input) => {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
};

const getAccessToken = async () => {
  if (cachedToken && Date.now() < cachedTokenExpiresAt - 60000) {
    return cachedToken;
  }

  let creds;
  try {
    creds = JSON.parse(CREDENTIALS_RAW);
  } catch (_) {
    throw new Error('Kredensial Service Account JSON Google Sheets tidak valid.');
  }
  if (!creds?.client_email || !creds?.private_key) {
    throw new Error('Service Account JSON harus memuat client_email dan private_key.');
  }

  const tokenEndpoint = validateWebhookUrl(creds.token_uri || 'https://oauth2.googleapis.com/token');
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(JSON.stringify({
    iss: creds.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: tokenEndpoint,
    exp: nowSec + 3600,
    iat: nowSec,
  }));

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = base64UrlEncode(signer.sign(creds.private_key));
  const assertion = `${header}.${claim}.${signature}`;

  const params = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const resp = await axios.post(tokenEndpoint, params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 10000,
    maxRedirects: 0,
  });

  cachedToken = resp.data?.access_token;
  const expiresIn = Number(resp.data?.expires_in || 3600);
  cachedTokenExpiresAt = Date.now() + expiresIn * 1000;
  if (!cachedToken) throw new Error('Gagal memperoleh access token Google Sheets.');
  return cachedToken;
};

const ALL_TOOLS = [
  {
    name: 'sheets_list_tabs',
    description: 'Melihat daftar nama tab/sheet pada Google Spreadsheet yang terhubung.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'sheets_read',
    description: 'Membaca rentang sel dari Google Spreadsheet (contoh range: "Sheet1!A1:E50").',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', description: 'Range A1 notation, misalnya Sheet1!A1:E50' },
      },
      required: ['range'],
    },
  },
  {
    name: 'sheets_append',
    description: 'Menambahkan baris baru ke Google Spreadsheet.',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', description: 'Range target, misalnya Sheet1!A:D' },
        values: {
          type: 'array',
          description: 'Array 2D berisi baris yang akan ditambahkan, mis. [["Budi", "0812", "Order"]]',
          items: { type: 'array', items: { type: 'string' } },
        },
      },
      required: ['range', 'values'],
    },
  },
];

const executeTool = async (name, args = {}) => {
  if (!allowedSet.has(name)) {
    throw new Error(`Tool "${name}" tidak diizinkan pada konfigurasi allowedTools device ini.`);
  }
  if (!SPREADSHEET_ID) {
    throw new Error('Spreadsheet ID belum dikonfigurasi.');
  }

  const token = await getAccessToken();
  const baseApi = validateWebhookUrl(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(SPREADSHEET_ID)}`);
  const headers = { Authorization: `Bearer ${token}` };

  if (name === 'sheets_list_tabs') {
    const resp = await axios.get(`${baseApi}?fields=properties.title,sheets.properties.title`, {
      headers,
      timeout: 10000,
      maxRedirects: 0,
    });
    const titles = (resp.data?.sheets || []).map((s) => s.properties?.title).filter(Boolean);
    return { spreadsheetTitle: resp.data?.properties?.title || '', tabs: titles };
  }

  if (name === 'sheets_read') {
    const range = String(args.range || 'Sheet1!A1:Z100').trim();
    const url = `${baseApi}/values/${encodeURIComponent(range)}`;
    const resp = await axios.get(url, { headers, timeout: 10000, maxRedirects: 0 });
    return { range: resp.data?.range || range, values: resp.data?.values || [] };
  }

  if (name === 'sheets_append') {
    const range = String(args.range || 'Sheet1!A:Z').trim();
    const values = Array.isArray(args.values) ? args.values : [];
    if (values.length === 0) throw new Error('Parameter values harus berupa array 2D non-kosong.');
    const url = `${baseApi}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`;
    const resp = await axios.post(url, { values }, { headers, timeout: 10000, maxRedirects: 0 });
    return {
      updatedRange: resp.data?.updates?.updatedRange || range,
      updatedRows: resp.data?.updates?.updatedRows || values.length,
    };
  }

  throw new Error(`Tool tidak dikenal: ${name}`);
};

const writeRpc = (obj) => {
  process.stdout.write(JSON.stringify(obj) + '\n');
};

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const trimmed = String(line || '').trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (_) {
    return;
  }

  if (msg.method === 'notifications/initialized' || msg.id === undefined) {
    return;
  }

  try {
    if (msg.method === 'initialize') {
      return writeRpc({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'wabot-google-sheets-mcp', version: '4.2.0' },
        },
      });
    }

    if (msg.method === 'tools/list') {
      const enabledTools = ALL_TOOLS.filter((t) => allowedSet.has(t.name));
      return writeRpc({ jsonrpc: '2.0', id: msg.id, result: { tools: enabledTools } });
    }

    if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      const data = await executeTool(toolName, toolArgs);
      return writeRpc({
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
      });
    }

    return writeRpc({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    });
  } catch (err) {
    return writeRpc({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: `Error: ${err.message}` }],
      },
    });
  }
});
