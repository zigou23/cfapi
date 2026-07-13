import { Hono } from 'hono';
import { applyRateLimit, rateLimited } from '../utils/rate-limit.js';
import { getClientIp, readJsonBody } from '../utils/http.js';

const txt = new Hono();

const BINDING_NAME = 'TEMP_KV';
const CODE_RE = /^[A-HJ-NP-Za-km-z1-9]{5,6}$/;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz123456789';
const DELETE_TOKEN_CHARS = `${CODE_CHARS}23456789`;
const MAX_CONTENT_LENGTH = 1024 * 1024;
const MAX_PASSWORD_LENGTH = 128;
const DEFAULT_TTL = 60 * 60;
const MAX_TTL = 7 * 24 * 60 * 60;
const PASSWORD_HASH_ITERATIONS = 100000;
const EXPIRY_SECONDS = {
  '5m': 5 * 60,
  '10m': 10 * 60,
  '1h': 60 * 60,
  '1d': 24 * 60 * 60,
  '7d': 7 * 24 * 60 * 60,
};
const HTML_OR_CODE_RE = /(?:<!doctype\s+html|<\/?(?:html|head|body|script|style|div|span|p|a|img|form|input|button|table|pre|code)\b|<[^>\n]+>|\b(?:function|const|let|var|class|import|export)\b|[{};]\s*$)/i;

txt.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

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
  const burnAfterRead = body.burnAfterRead === true;
  const maxReads = burnAfterRead ? 1 : normalizeMaxReads(body.maxReads);
  const contentType = detectContentType(content, body.contentType);
  const size = new TextEncoder().encode(content).length;
  const password = typeof body.password === 'string' ? body.password : '';

  if (!content.trim()) {
    return c.json({ error: 'Content is required' }, 400);
  }

  if (size > MAX_CONTENT_LENGTH) {
    return c.json({ error: 'Content is too large' }, 413);
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return c.json({ error: `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters` }, 400);
  }

  const passwordMeta = password ? await hashPassword(password) : null;

  const code = await createCode(store);
  const deleteToken = randomString(24, DELETE_TOKEN_CHARS);
  const now = Date.now();
  const record = {
    code,
    title,
    content,
    burnAfterRead,
    maxReads,
    remainingReads: maxReads,
    readCount: 0,
    contentType,
    passwordSalt: passwordMeta?.salt || null,
    passwordHash: passwordMeta?.hash || null,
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
    burnAfterRead,
    contentType,
    hasPassword: Boolean(passwordMeta),
    size: record.size,
  }, 201);
});

txt.get('/:code', async (c) => {
  const store = getStore(c);
  if (!store) return missingStore(c);

  const code = normalizeCode(c.req.param('code'));
  if (!code) return c.json({ error: 'Invalid code' }, 400);

  const record = await readRecord(store, code);
  if (!record) return c.json({ error: 'Not found or expired' }, 404);

  if (record.passwordHash) {
    return c.json({
      code: record.code,
      title: record.title,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      size: record.size,
      contentType: record.contentType || detectContentType(record.content),
      maxReads: record.maxReads,
      remainingReads: getRemainingReads(record),
      burnAfterRead: Boolean(record.burnAfterRead),
      passwordRequired: true,
    });
  }

  const limit = await applyRateLimit(c.env.TXT_READ_RATE_LIMITER, {
    key: `txt:read:${getClientIp(c.req.raw)}`
  });

  if (!limit.success) {
    return rateLimited(c, 'txt_read_limit_exceeded');
  }

  return consumeAndReturn(c, store, record);
});

txt.post('/:code/read', async (c) => {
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

  if (!record.passwordHash) {
    return consumeAndReturn(c, store, record);
  }

  const body = await readJsonBody(c);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length > MAX_PASSWORD_LENGTH) {
    return c.json({ error: `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters` }, 400);
  }
  const passwordOk = await verifyPassword(password, record.passwordSalt, record.passwordHash);

  if (!passwordOk) {
    return c.json({ error: 'Password is incorrect', passwordRequired: true }, 401);
  }

  return consumeAndReturn(c, store, record);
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

async function consumeAndReturn(c, store, record) {
  if (hasNoReadsLeft(record)) {
    await store.delete(storageKey(record.code));
    return c.json({ error: 'Read limit reached' }, 410);
  }

  record.readCount = Number(record.readCount || 0) + 1;
  if (record.maxReads) {
    record.remainingReads = Math.max(getRemainingReads(record) - 1, 0);
  }

  const responseBody = {
    code: record.code,
    title: record.title,
    content: record.content,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    size: record.size,
    contentType: record.contentType || detectContentType(record.content),
    readCount: record.readCount,
    maxReads: record.maxReads,
    remainingReads: getRemainingReads(record),
    burnAfterRead: Boolean(record.burnAfterRead),
    passwordRequired: false,
  };

  if (record.burnAfterRead || (record.maxReads && record.remainingReads <= 0)) {
    await store.delete(storageKey(record.code));
  } else {
    await persistWithRemainingTtl(store, record);
  }

  return c.json(responseBody);
}

function hasNoReadsLeft(record) {
  return Boolean(record.maxReads) && getRemainingReads(record) <= 0;
}

function getRemainingReads(record) {
  if (!record.maxReads) return null;
  if (Number.isFinite(Number(record.remainingReads))) {
    return Math.max(Number(record.remainingReads), 0);
  }
  return Math.max(Number(record.maxReads) - Number(record.readCount || 0), 0);
}

async function hashPassword(password, salt = randomString(16, DELETE_TOKEN_CHARS)) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const hashBuffer = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(salt),
      iterations: PASSWORD_HASH_ITERATIONS,
    },
    key,
    256
  );
  return {
    salt,
    hash: bufferToBase64(hashBuffer),
  };
}

async function verifyPassword(password, salt, expectedHash) {
  if (!password || !salt || !expectedHash) return false;
  const actual = await hashPassword(password, salt);
  return timingSafeEqual(actual.hash, expectedHash);
}

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i += 1) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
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
