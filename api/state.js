// O caderno inteiro é um documento JSON com versão (evita um aparelho sobrescrever o outro).
// GET /api/state            -> { data, version }
// GET /api/state?v=1        -> { version }  (checagem barata ao voltar para a aba)
// PUT /api/state { data, baseVersion, force? } -> { version } | 409 { version }
import { route, body, sql, HttpError, requireSession } from '../lib/core.js';

const MAX_BYTES = 4_000_000;

export default route({
  async GET(req) {
    requireSession(req);
    if (req.query?.v) {
      const [r] = await sql`SELECT version FROM app_state WHERE id = 1`;
      return { version: r ? Number(r.version) : 0 };
    }
    const [r] = await sql`SELECT data, version FROM app_state WHERE id = 1`;
    return r ? { data: r.data, version: Number(r.version) } : { data: null, version: 0 };
  },

  async PUT(req, res) {
    requireSession(req);
    const b = body(req);
    if (!b.data || typeof b.data !== 'object' || !Array.isArray(b.data.topics)) throw new HttpError(400, 'Dados inválidos.');
    const json = JSON.stringify(b.data);
    if (json.length > MAX_BYTES) throw new HttpError(413, 'Caderno grande demais para salvar de uma vez.');
    const base = Number(b.baseVersion) || 0;
    let rows;
    if (b.force) {
      rows = await sql`INSERT INTO app_state (id, data, version) VALUES (1, ${json}::jsonb, 1)
        ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, version = app_state.version + 1, updated_at = now()
        RETURNING version`;
    } else if (base === 0) {
      rows = await sql`INSERT INTO app_state (id, data, version) VALUES (1, ${json}::jsonb, 1)
        ON CONFLICT (id) DO NOTHING RETURNING version`;
    } else {
      rows = await sql`UPDATE app_state SET data = ${json}::jsonb, version = version + 1, updated_at = now()
        WHERE id = 1 AND version = ${base} RETURNING version`;
    }
    if (!rows.length) {
      const [cur] = await sql`SELECT version FROM app_state WHERE id = 1`;
      res.status(409).json({ error: 'Os dados mudaram em outro aparelho.', version: cur ? Number(cur.version) : 0 });
      return;
    }
    return { version: Number(rows[0].version) };
  },
});
