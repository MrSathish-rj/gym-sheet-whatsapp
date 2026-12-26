// Staff Authentication Middleware (Zero external dependencies, built on node:crypto)
// Configure in .env:
//   STAFF_USERNAME=admin
//   STAFF_PASSWORD=your-strong-password
//   SESSION_SECRET=long-random-hex-secret

import crypto from 'node:crypto';

const COOKIE_NAME = 'gympulse_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Generated per boot if SESSION_SECRET is not provided in .env
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret() {
  return process.env.SESSION_SECRET || EPHEMERAL_SECRET;
}

export function getStaffCredentials() {
  const username = String(process.env.STAFF_USERNAME || 'admin').trim();
  const password = String(process.env.STAFF_PASSWORD || 'gympulse123');
  const usingDefault = !process.env.STAFF_PASSWORD;
  return { username, password, usingDefault };
}

function safeEqualString(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

function signPayload(payloadB64) {
  return crypto.createHmac('sha256', getSessionSecret()).update(payloadB64).digest('base64url');
}

export function createSessionToken(username) {
  const payload = {
    user: username,
    role: 'staff',
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = signPayload(payloadB64);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getSessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  return verifySessionToken(cookies[COOKIE_NAME]);
}

export function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`
  );
}

export function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
  );
}

export function verifyCredentials(username, password) {
  const creds = getStaffCredentials();
  const userOk = safeEqualString(String(username || '').trim(), creds.username);
  const passOk = safeEqualString(String(password || ''), creds.password);
  return userOk && passOk;
}

// Simple per-IP login rate limiter (max 8 failed attempts / 5 min)
const loginAttempts = new Map();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 5 * 60 * 1000;

export function checkLoginRateLimit(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.windowStart > WINDOW_MS) {
    return { allowed: true };
  }
  if (entry.count >= MAX_ATTEMPTS) {
    const retrySec = Math.ceil((WINDOW_MS - (now - entry.windowStart)) / 1000);
    return { allowed: false, retrySec };
  }
  return { allowed: true };
}

export function recordLoginFailure(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.windowStart > WINDOW_MS) {
    loginAttempts.set(key, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(ip) {
  loginAttempts.delete(ip || 'unknown');
}

export function requireAuthPage(req, res, next) {
  const session = getSessionFromRequest(req);
  if (!session) {
    return res.redirect('/login');
  }
  req.staffSession = session;
  next();
}

export function requireAuthApi(req, res, next) {
  const session = getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }
  req.staffSession = session;
  next();
}
