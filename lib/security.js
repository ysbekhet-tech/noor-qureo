'use strict';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; '),
};

function trustProxy() {
  return String(process.env.TRUST_PROXY || '').trim() === '1';
}

function clientIp(request) {
  if (trustProxy()) {
    const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0];
    if (forwarded?.trim()) return forwarded.trim();
  }
  return request.socket?.remoteAddress || 'unknown';
}

function expectedOrigins(request) {
  if (process.env.PUBLIC_ORIGIN) {
    return [String(process.env.PUBLIC_ORIGIN).replace(/\/$/, '')];
  }
  const proto = trustProxy()
    ? String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    : '';
  const scheme = proto || (request.socket?.encrypted ? 'https' : 'http');
  const host = (trustProxy() && request.headers['x-forwarded-host']) || request.headers.host;
  return host ? [`${scheme}://${host}`] : [];
}

function originAllowed(request) {
  const origin = request.headers.origin;
  if (!origin) return true; // Non-browser clients do not send Origin.
  const clean = String(origin).replace(/\/$/, '');
  return expectedOrigins(request).includes(clean);
}

function ipAllowed(request) {
  const raw = String(process.env.ADMIN_IP_ALLOWLIST || '').trim();
  if (!raw) return true;
  const allowed = new Set(raw.split(',').map((item) => item.trim()).filter(Boolean));
  return allowed.has(clientIp(request));
}

const buckets = new Map();

function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || now - entry.start >= windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return { ok: true };
  }
  entry.count += 1;
  if (entry.count > max) {
    return { ok: false, retryAfter: Math.ceil((entry.start + windowMs - now) / 1000) };
  }
  return { ok: true };
}

function cookieString(name, value, options = {}) {
  const parts = [
    `${name}=${value}`,
    `Path=${options.path || '/'}`,
    'HttpOnly',
    `SameSite=${options.sameSite || 'Lax'}`,
  ];
  if (options.secure) parts.push('Secure');
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  return parts.join('; ');
}

function cookiesEnabled() {
  return String(process.env.COOKIE_SECURE || '').trim() === '1'
    || String(process.env.NODE_ENV || '').toLowerCase() === 'production';
}

module.exports = {
  SECURITY_HEADERS,
  clientIp,
  originAllowed,
  ipAllowed,
  rateLimit,
  cookieString,
  cookiesEnabled,
};
