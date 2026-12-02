// Cloudflare Pages Function: POST a finished game record, stored in the KV
// namespace bound as GAMES (same record shape as the Netlify version).
const MAX_BYTES = 96 * 1024;

export async function onRequestPost({ request, env }) {
  const text = await request.text();
  if (text.length > MAX_BYTES) return new Response('record too large', { status: 413 });
  let rec;
  try { rec = JSON.parse(text); } catch (e) { return new Response('bad json', { status: 400 }); }
  if (!rec || !Array.isArray(rec.moves) || rec.moves.length < 10 || !rec.finished) {
    return new Response('not a finished game record', { status: 400 });
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const key = `${ts}-${Math.random().toString(36).slice(2, 8)}`;
  await env.GAMES.put(key, JSON.stringify({
    saved_at: new Date().toISOString(),
    country: request.headers.get('cf-ipcountry') || null,
    ...rec,
  }));
  return Response.json({ ok: true, key });
}

export function onRequest() { return new Response('POST only', { status: 405 }); }
