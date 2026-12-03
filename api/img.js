// Imagens das anotações, guardadas no Neon (o app já reduz para no máximo 1600px antes de enviar).
// POST   /api/img { mime, data(base64) } -> { id, url }
// GET    /api/img?id=...                 -> a imagem
// DELETE /api/img?id=...
import crypto from 'node:crypto';
import { route, body, sql, HttpError, requireSession } from '../lib/core.js';

const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX = 3_000_000;
const validId = (id) => /^[A-Za-z0-9_-]{10,40}$/.test(String(id || ''));

export default route({
  async POST(req) {
    requireSession(req);
    const b = body(req);
    if (!TYPES.has(b.mime)) throw new HttpError(415, 'Formato de imagem não aceito (use JPEG, PNG, WebP ou GIF).');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw new HttpError(400, 'Imagem vazia.');
    if (buf.length > MAX) throw new HttpError(413, 'Imagem grande demais (máximo 3 MB).');
    const id = crypto.randomBytes(12).toString('base64url');
    await sql`INSERT INTO images (id, mime, data, size) VALUES (${id}, ${b.mime}, ${buf.toString('base64')}, ${buf.length})`;
    return { id, url: `/api/img?id=${id}` };
  },

  async GET(req, res) {
    requireSession(req);
    const id = req.query?.id;
    if (!validId(id)) throw new HttpError(400, 'id inválido.');
    const [r] = await sql`SELECT mime, data FROM images WHERE id = ${id}`;
    if (!r || !TYPES.has(r.mime)) throw new HttpError(404, 'Imagem não encontrada.');
    res.setHeader('Content-Type', r.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.status(200).send(Buffer.from(r.data, 'base64'));
  },

  async DELETE(req) {
    requireSession(req);
    const id = req.query?.id;
    if (!validId(id)) throw new HttpError(400, 'id inválido.');
    await sql`DELETE FROM images WHERE id = ${id}`;
    return { ok: true };
  },
});
