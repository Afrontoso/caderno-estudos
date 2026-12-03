// Utilidades compartilhadas pelas funções da Vercel: banco (Neon), cookies e sessão.
import crypto from 'node:crypto';
import { neon } from '@neondatabase/serverless';

let _sql = null;
/** Cliente SQL (tagged template). Os testes trocam por outro com setSql(). */
export function sql(strings, ...values) {
  if (!_sql) {
    if (!process.env.DATABASE_URL) throw new HttpError(500, 'DATABASE_URL não configurada.');
    _sql = neon(process.env.DATABASE_URL);
  }
  return _sql(strings, ...values);
}
export function setSql(fn) { _sql = fn; schemaReady = null; }

let schemaReady = null;
/** Cria as tabelas na primeira chamada (idempotente). */
export function ensureSchema() {
  schemaReady ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS passkeys (
      id text PRIMARY KEY,
      public_key text NOT NULL,
      counter bigint NOT NULL DEFAULT 0,
      transports text NOT NULL DEFAULT '',
      name text NOT NULL DEFAULT 'Passkey',
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz)`;
    await sql`CREATE TABLE IF NOT EXISTS app_state (
      id int PRIMARY KEY,
      data jsonb NOT NULL,
      version bigint NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS images (
      id text PRIMARY KEY,
      mime text NOT NULL,
      data text NOT NULL,
      size int NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS login_failures (
      ip text NOT NULL,
      at timestamptz NOT NULL DEFAULT now())`;
  })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Envolve um handler: JSON, schema, erros e cabeçalhos padrão. */
export function route(methods) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const fn = methods[req.method];
      if (!fn) throw new HttpError(405, 'Método não permitido.');
      if (req.method !== 'GET') checkSameOrigin(req);
      await ensureSchema();
      const out = await fn(req, res);
      if (!res.headersSent && out !== undefined) res.status(200).json(out);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) res.status(status).json({ error: status === 500 ? 'Erro interno.' : e.message });
    }
  };
}

/** Bloqueia POST/PUT/DELETE vindos de outros sites (proteção contra CSRF, além do SameSite). */
function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin && origin !== expectedOrigin(req)) throw new HttpError(403, 'Origem não permitida.');
}

export function body(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (typeof b === 'string' && b) { try { return JSON.parse(b); } catch { /* cai no erro abaixo */ } }
  throw new HttpError(400, 'Corpo JSON inválido.');
}

/* ---------- Relying party (domínio das passkeys) ---------- */
export function rpID(req) {
  return process.env.RP_ID || hostOf(req).split(':')[0];
}
export function expectedOrigin(req) {
  if (process.env.ORIGIN) return process.env.ORIGIN;
  const host = hostOf(req);
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}
function hostOf(req) { return String(req.headers['x-forwarded-host'] || req.headers.host || ''); }

/* ---------- Cookies assinados ---------- */
function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new HttpError(500, 'SESSION_SECRET ausente ou curta (mínimo 32 caracteres).');
  return s;
}
const b64u = (buf) => Buffer.from(buf).toString('base64url');
function sign(payload) {
  const p = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret()).update(p).digest('base64url');
  return `${p}.${mac}`;
}
function unsign(token) {
  if (!token || typeof token !== 'string') return null;
  const [p, mac] = token.split('.');
  if (!p || !mac) return null;
  const good = crypto.createHmac('sha256', secret()).update(p).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== good.length || !crypto.timingSafeEqual(got, good)) return null;
  try {
    const data = JSON.parse(Buffer.from(p, 'base64url').toString());
    return data.exp && data.exp > Date.now() ? data : null;
  } catch { return null; }
}
export function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setCookie(req, res, name, value, maxAgeSec) {
  const secure = expectedOrigin(req).startsWith('https://') ? '; Secure' : '';
  const c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}

const SESSION = 'ce_session', CHALLENGE = 'ce_challenge';
const SESSION_DAYS = 30;
export function startSession(req, res) {
  setCookie(req, res, SESSION, sign({ s: 1, exp: Date.now() + SESSION_DAYS * 864e5 }), SESSION_DAYS * 86400);
}
export function endSession(req, res) { setCookie(req, res, SESSION, '', 0); }
export function isLoggedIn(req) { return !!unsign(cookies(req)[SESSION])?.s; }
export function requireSession(req) { if (!isLoggedIn(req)) throw new HttpError(401, 'Faça login.'); }

export function saveChallenge(req, res, kind, challenge) {
  setCookie(req, res, CHALLENGE, sign({ k: kind, c: challenge, exp: Date.now() + 5 * 60e3 }), 300);
}
export function takeChallenge(req, res, kind) {
  const data = unsign(cookies(req)[CHALLENGE]);
  setCookie(req, res, CHALLENGE, '', 0);
  if (!data || data.k !== kind) throw new HttpError(400, 'Desafio expirado. Tente de novo.');
  return data.c;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim() || 'desconhecido';
}
