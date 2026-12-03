// Gera flashcards, questões e mapas mentais com o Claude. Só funciona logado e com ANTHROPIC_API_KEY.
// POST /api/ai { prompt } -> { data }  (data é o JSON que o modelo devolveu)
import Anthropic from '@anthropic-ai/sdk';
import { route, body, HttpError, requireSession } from '../lib/core.js';

const MAX_PROMPT = 30_000;
let client = null;

function parseJson(text) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(t); } catch { /* tenta achar o JSON dentro do texto */ }
  const m = t.match(/[[{][\s\S]*[\]}]/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* segue para o erro */ } }
  throw new HttpError(502, 'A IA respondeu num formato inesperado. Tente de novo.');
}

export default route({
  async POST(req) {
    requireSession(req);
    if (!process.env.ANTHROPIC_API_KEY) throw new HttpError(503, 'IA não configurada (falta ANTHROPIC_API_KEY).');
    const prompt = String(body(req).prompt || '');
    if (!prompt.trim()) throw new HttpError(400, 'Pedido vazio.');
    if (prompt.length > MAX_PROMPT) throw new HttpError(413, 'Anotações longas demais para gerar de uma vez.');

    client ??= new Anthropic();
    let msg;
    try {
      msg = await client.beta.messages.create({
        model: 'claude-opus-5-5',
        max_tokens: 16000,
        output_config: { effort: 'medium' },
        // Se o modelo recusar por engano, a API tenta de novo num modelo de reserva na mesma chamada.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: 'Você ajuda um estudante brasileiro a revisar conteúdo de concursos públicos e da faculdade. Responda somente com JSON válido, sem texto antes ou depois e sem cercas de código.',
        messages: [{ role: 'user', content: prompt }],
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, 'Muitos pedidos à IA. Espere um pouco.');
      if (e instanceof Anthropic.AuthenticationError) throw new HttpError(503, 'ANTHROPIC_API_KEY inválida.');
      if (e instanceof Anthropic.APIError) throw new HttpError(502, 'A IA está indisponível agora. Tente de novo.');
      throw e;
    }
    if (msg.stop_reason === 'refusal') throw new HttpError(422, 'A IA recusou este pedido.');
    if (msg.stop_reason === 'max_tokens') throw new HttpError(502, 'A resposta da IA veio cortada. Peça menos itens.');
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { data: parseJson(text) };
  },
});
