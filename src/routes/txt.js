import { Hono } from 'hono';
import { applyRateLimit, rateLimited } from '../utils/rate-limit.js';
import { getClientIp, readJsonBody } from '../utils/http.js';

const txt = new Hono();

const BINDING_NAME = 'TEMP_KV';
const CODE_RE = /^[A-HJ-NP-Za-km-z1-9]{5,6}$/;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz123456789';
const DELETE_TOKEN_CHARS = `${CODE_CHARS}23456789`;
const MAX_CONTENT_LENGTH = 1024 * 1024;
const DEFAULT_TTL = 60 * 60;
const MAX_TTL = 7 * 24 * 60 * 60;
const EXPIRY_SECONDS = {
  '5m': 5 * 60,
  '10m': 10 * 60,
  '1h': 60 * 60,
  '1d': 24 * 60 * 60,
  '7d': 7 * 24 * 60 * 60,
};
const HTML_OR_CODE_RE = /(?:<!doctype\s+html|<\/?(?:html|head|body|script|style|div|span|p|a|img|form|input|button|table|pre|code)\b|<[^>\n]+>|\b(?:function|const|let|var|class|import|export)\b|[{};]\s*$)/i;

txt.post('/', async (c) => {
  const store = getStore(c);
  if (!store) return missingStore(c);

  const limit = await applyRateLimit(c.env.TXT_CREATE_RATE_LIMITER, {
    key: `txt:create:${getClientIp(c.req.raw)}`
  });

  if (!limit.success) {
    return rateLimited(c, 'txt_create_limit_exceeded');
  }

  const body = await readJsonBody(c);
  const content = typeof body.content === 'string' ? body.content : '';
  const title = cleanTitle(body.title);
  const ttl = normalizeTtl(body.expiry);
  const maxReads = normalizeMaxReads(body.maxReads);
  const contentType = detectContentType(content, body.contentType);
  const size = new TextEncoder().encode(content).length;

  if (!content.trim()) {
    return c.json({ error: 'Content is required' }, 400);
  }

  if (size > MAX_CONTENT_LENGTH) {
    return c.json({ error: 'Content is too large' }, 413);
  }

  const code = await createCode(store);
  const deleteToken = randomString(24, DELETE_TOKEN_CHARS);
  const now = Date.now();
  const record = {
    code,
    title,
    content,
    maxReads,
    readCount: 0,
    contentType,
    deleteToken,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl * 1000).toISOString(),
    size,
  };

  await store.put(storageKey(code), JSON.stringify(record), { expirationTtl: ttl });

  return c.json({
    code,
    deleteToken,
    expiresAt: record.expiresAt,
    maxReads,
    contentType,
    size: record.size,
  }, 201);
});

txt.get('/:code', async (c) => {
  const store = getStore(c);
  if (!store) return missingStore(c);

  const limit = await applyRateLimit(c.env.TXT_READ_RATE_LIMITER, {
    key: `txt:read:${getClientIp(c.req.raw)}`
  });

  if (!limit.success) {
    return rateLimited(c, 'txt_read_limit_exceeded');
  }

  const code = normalizeCode(c.req.param('code'));
  if (!code) return c.json({ error: 'Invalid code' }, 400);

  const record = await readRecord(store, code);
  if (!record) return c.json({ error: 'Not found or expired' }, 404);

  record.readCount = Number(record.readCount || 0) + 1;
  const remainingReads = record.maxReads ? Math.max(record.maxReads - record.readCount, 0) : null;

  if (record.maxReads && record.readCount >= record.maxReads) {
    await store.delete(storageKey(code));
  } else {
    await persistWithRemainingTtl(store, record);
  }

  return c.json({
    code: record.code,
    title: record.title,
    content: record.content,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    size: record.size,
    contentType: record.contentType || detectContentType(record.content),
    readCount: record.readCount,
    maxReads: record.maxReads,
    remainingReads,
  });
});

txt.delete('/:code', async (c) => {
  const store = getStore(c);
  if (!store) return missingStore(c);

  const code = normalizeCode(c.req.param('code'));
  if (!code) return c.json({ error: 'Invalid code' }, 400);

  const body = await readJsonBody(c);
  const token = body.deleteToken || c.req.header('x-delete-token');
  const record = await readRecord(store, code);

  if (!record) return c.json({ ok: true });
  if (!token || token !== record.deleteToken) {
    return c.json({ error: 'Invalid delete token' }, 403);
  }

  await store.delete(storageKey(code));
  return c.json({ ok: true });
});

function getStore(c) {
  return c.env[BINDING_NAME];
}

function missingStore(c) {
  return c.json({ error: `KV binding ${BINDING_NAME} is not configured` }, 500);
}

function storageKey(code) {
  return `txt:${code}`;
}

async function createCode(store) {
  for (const length of [5, 5, 5, 6, 6, 6]) {
    const code = randomString(length, CODE_CHARS);
    const existing = await store.get(storageKey(code));
    if (!existing) return code;
  }

  throw new Error('Unable to allocate short code');
}

function randomString(length, alphabet) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);

  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

function cleanTitle(value) {
  const title = String(value || '').trim().replace(/\s+/g, ' ');
  return title.slice(0, 80);
}

function normalizeTtl(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return clamp(Math.floor(value), 60, MAX_TTL);
  }

  return EXPIRY_SECONDS[String(value || '')] || DEFAULT_TTL;
}

function normalizeMaxReads(value) {
  const reads = Number(value);
  if (!Number.isFinite(reads) || reads <= 0) return null;
  return clamp(Math.floor(reads), 1, 1000);
}

function detectContentType(content, requestedType = '') {
  if (requestedType === 'code') return 'code';
  return HTML_OR_CODE_RE.test(content) ? 'code' : 'text';
}

function normalizeCode(value) {
  const code = String(value || '').trim();
  return CODE_RE.test(code) ? code : '';
}

async function readRecord(store, code) {
  const value = await store.get(storageKey(code));
  if (!value) return null;

  try {
    const record = JSON.parse(value);
    if (new Date(record.expiresAt).getTime() <= Date.now()) {
      await store.delete(storageKey(code));
      return null;
    }
    return record;
  } catch {
    await store.delete(storageKey(code));
    return null;
  }
}

async function persistWithRemainingTtl(store, record) {
  const ttl = Math.floor((new Date(record.expiresAt).getTime() - Date.now()) / 1000);
  if (ttl <= 0) {
    await store.delete(storageKey(record.code));
    return;
  }

  await store.put(storageKey(record.code), JSON.stringify(record), { expirationTtl: ttl });
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export default txt;
