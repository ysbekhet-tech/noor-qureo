'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEV_KEY_FILE = path.join(DATA_DIR, 'dev-key.txt');

let cachedKey = null;

function isProduction() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'production';
}

async function getKey() {
  if (cachedKey) return cachedKey;

  const fromEnv = process.env.DATA_ENCRYPTION_KEY;
  if (fromEnv) {
    const key = Buffer.from(String(fromEnv).trim(), 'base64');
    if (key.length !== 32) {
      throw new Error('DATA_ENCRYPTION_KEY لازم تكون 32 بايت بصيغة base64.');
    }
    cachedKey = key;
    return key;
  }

  if (isProduction()) {
    throw new Error('لازم تضيف DATA_ENCRYPTION_KEY في متغيرات البيئة قبل التشغيل على السيرفر.');
  }

  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  try {
    const existing = await fs.readFile(DEV_KEY_FILE, 'utf8');
    const key = Buffer.from(existing.trim(), 'base64');
    if (key.length === 32) {
      cachedKey = key;
      return key;
    }
  } catch { /* create below */ }

  const key = crypto.randomBytes(32);
  await fs.writeFile(DEV_KEY_FILE, key.toString('base64'), { mode: 0o600 });
  console.warn('[dev] تم إنشاء مفتاح تشفير محلي في data/dev-key.txt — مش تستخدمه على السيرفر الفعلي.');
  cachedKey = key;
  return key;
}

function encryptBuffer(buffer, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, encrypted]);
}

function decryptBuffer(payload, key) {
  if (!Buffer.isBuffer(payload) || payload.length < 1 + 12 + 16) {
    throw new Error('بيانات مشفرة غير صالحة.');
  }
  const version = payload[0];
  if (version !== 1) throw new Error('صيغة التشفير غير مدعومة.');
  const iv = payload.subarray(1, 13);
  const tag = payload.subarray(13, 29);
  const encrypted = payload.subarray(29);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

async function encryptJson(value) {
  const key = await getKey();
  return encryptBuffer(Buffer.from(JSON.stringify(value), 'utf8'), key);
}

async function decryptJson(payload) {
  const key = await getKey();
  const text = decryptBuffer(payload, key).toString('utf8');
  return JSON.parse(text);
}

async function encryptToFile(targetPath, buffer) {
  const key = await getKey();
  await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const payload = encryptBuffer(buffer, key);
  const temp = `${targetPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(temp, payload, { mode: 0o600 });
  await fs.rename(temp, targetPath);
}

async function decryptFromFile(sourcePath) {
  const key = await getKey();
  return decryptBuffer(await fs.readFile(sourcePath), key);
}

async function secureDelete(targetPath) {
  try {
    const stat = await fs.stat(targetPath);
    const key = await getKey();
    const overwrite = crypto.randomBytes(Math.max(stat.size, 1024));
    await fs.writeFile(targetPath, overwrite, { mode: 0o600 });
    const handle = await fs.open(targetPath, 'r+');
    try {
      await handle.sync();
    } catch { /* best effort */ } finally {
      await handle.close();
    }
  } catch { /* nothing to overwrite */ }
  try {
    await fs.unlink(targetPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const derived = crypto.scryptSync(String(password), salt, 32, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const salt = Buffer.from(saltB64, 'base64');
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function safeEqualString(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = {
  DATA_DIR,
  getKey,
  encryptJson,
  decryptJson,
  encryptBuffer,
  decryptBuffer,
  encryptToFile,
  decryptFromFile,
  secureDelete,
  tokenHash,
  randomToken,
  hashPassword,
  verifyPassword,
  safeEqualString,
};
