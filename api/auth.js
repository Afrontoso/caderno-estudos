// Login sem senha, só com passkey (o 1Password guarda e preenche).
// GET  /api/auth?a=status | list
// POST /api/auth?a=reg-options | reg-verify | auth-options | auth-verify | logout | delete
import crypto from 'node:crypto';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import {
  route, body, sql, HttpError, rpID, expectedOrigin, isLoggedIn, requireSession,
  startSession, endSession, saveChallenge, takeChallenge, safeEqual, clientIp,
} from '../lib/core.js';

const RP_NAME = 'Caderno de Estudos';
// Um único dono: todas as passkeys pertencem ao mesmo "usuário".
const USER_ID = crypto.createHash('sha256').update('caderno-estudos:dono').digest().subarray(0, 16);
const MAX_FAILURES = 10, WINDOW_MIN = 15;

async function passkeyCount() {
  const [r] = await sql`SELECT count(*)::int AS n FROM passkeys`;
  return r.n;
}

/** Cadastrar passkey: logado, ou o primeiro cadastro com o SETUP_TOKEN. */
async function canRegister(req, setupToken) {
  if (isLoggedIn(req)) return;
  if (await passkeyCount() > 0) throw new HttpError(403, 'Já existe uma passkey. Entre com ela para cadastrar outra.');
  const expected = process.env.SETUP_TOKEN;
  if (!expected || expected.length < 16) throw new HttpError(500, 'Configure SETUP_TOKEN (mínimo 16 caracteres) na Vercel para o primeiro cadastro.');
  if (!setupToken || !safeEqual(setupToken, expected)) throw new HttpError(403, 'Código de configuração incorreto.');
}

async function tooManyFailures(req) {
  const [r] = await sql`SELECT count(*)::int AS n FROM login_failures
    WHERE ip = ${clientIp(req)} AND at > now() - make_interval(mins => ${WINDOW_MIN})`;
  if (r.n >= MAX_FAILURES) throw new HttpError(429, 'Muitas tentativas. Espere 15 minutos.');
}
async function recordFailure(req) {
  await sql`INSERT INTO login_failures (ip) VALUES (${clientIp(req)})`;
  await sql`DELETE FROM login_failures WHERE at < now() - interval '1 day'`;
}

const actions = {
  async status(req) {
    return {
      loggedIn: isLoggedIn(req),
      hasPasskey: (await passkeyCount()) > 0,
      ai: !!process.env.ANTHROPIC_API_KEY,
    };
  },

  async list(req) {
    requireSession(req);
    const rows = await sql`SELECT id, name, created_at, last_used_at FROM passkeys ORDER BY created_at`;
    return { passkeys: rows };
  },

  async 'reg-options'(req, res) {
    const b = body(req);
    await canRegister(req, b.setupToken);
    const existing = await sql`SELECT id, transports FROM passkeys`;
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: rpID(req),
      userName: 'dono',
      userDisplayName: 'Dono do caderno',
      userID: USER_ID,
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports ? c.transports.split(',') : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    saveChallenge(req, res, 'reg', options.challenge);
    return options;
  },

  async 'reg-verify'(req, res) {
    const b = body(req);
    await canRegister(req, b.setupToken);
    const challenge = takeChallenge(req, res, 'reg');
    let v;
    try {
      v = await verifyRegistrationResponse({
        response: b.response,
        expectedChallenge: challenge,
        expectedOrigin: expectedOrigin(req),
        expectedRPID: rpID(req),
        requireUserVerification: true,
      });
    } catch (e) {
      throw new HttpError(400, 'Não consegui validar a passkey: ' + e.message);
    }
    if (!v.verified) throw new HttpError(400, 'Passkey não verificada.');
    const { credential } = v.registrationInfo;
    const name = String(b.name || 'Passkey').slice(0, 60);
    await sql`INSERT INTO passkeys (id, public_key, counter, transports, name)
      VALUES (${credential.id}, ${Buffer.from(credential.publicKey).toString('base64url')},
              ${credential.counter}, ${(credential.transports || []).join(',')}, ${name})`;
    startSession(req, res);
    return { ok: true };
  },

  async 'auth-options'(req, res) {
    await tooManyFailures(req);
    const options = await generateAuthenticationOptions({ rpID: rpID(req), userVerification: 'required' });
    saveChallenge(req, res, 'auth', options.challenge);
    return options;
  },

  async 'auth-verify'(req, res) {
    await tooManyFailures(req);
    const b = body(req);
    const challenge = takeChallenge(req, res, 'auth');
    const id = String(b.response?.id || '');
    const [row] = await sql`SELECT id, public_key, counter, transports FROM passkeys WHERE id = ${id}`;
    if (!row) { await recordFailure(req); throw new HttpError(401, 'Passkey desconhecida.'); }
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: b.response,
        expectedChallenge: challenge,
        expectedOrigin: expectedOrigin(req),
        expectedRPID: rpID(req),
        requireUserVerification: true,
        credential: {
          id: row.id,
          publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')),
          counter: Number(row.counter),
          transports: row.transports ? row.transports.split(',') : undefined,
        },
      });
    } catch (e) {
      await recordFailure(req);
      throw new HttpError(401, 'Não consegui validar a passkey: ' + e.message);
    }
    if (!v.verified) { await recordFailure(req); throw new HttpError(401, 'Passkey não verificada.'); }
    await sql`UPDATE passkeys SET counter = ${v.authenticationInfo.newCounter}, last_used_at = now() WHERE id = ${row.id}`;
    startSession(req, res);
    return { ok: true };
  },

  async logout(req, res) {
    endSession(req, res);
    return { ok: true };
  },

  async delete(req) {
    requireSession(req);
    const id = String(body(req).id || '');
    if ((await passkeyCount()) <= 1) throw new HttpError(400, 'Essa é sua única passkey. Cadastre outra antes de remover.');
    await sql`DELETE FROM passkeys WHERE id = ${id}`;
    return { ok: true };
  },
};

const GET_ACTIONS = new Set(['status', 'list']);
function dispatch(isGet) {
  return (req, res) => {
    const a = String(req.query?.a || '');
    if (!actions[a] || GET_ACTIONS.has(a) !== isGet) throw new HttpError(404, 'Ação desconhecida.');
    return actions[a](req, res);
  };
}
export default route({ GET: dispatch(true), POST: dispatch(false) });
