// Cloudflare Pages Function: same-origin proxy from the page to the AI Worker
// (service binding AI in wrangler.toml -> worker "lzcarcassonneai-ai"). The
// proxy spends no CPU itself; the search runs in the bound Worker.
export async function onRequestPost({ request, env }) {
  if (!env.AI) return new Response('AI service not bound', { status: 503 });
  const body = await request.text();
  if (body.length > 64 * 1024) return new Response('too large', { status: 413 });
  const res = await env.AI.fetch(new Request('https://ai.internal/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' } });
}
export function onRequest() { return new Response('POST only', { status: 405 }); }
