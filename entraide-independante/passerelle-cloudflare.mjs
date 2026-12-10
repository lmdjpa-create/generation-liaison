const UPSTREAM = 'https://entraide-pilote-independant.onrender.com';

export async function forward(request, env, send = fetch) {
  const secret = env.ENTRAIDE_GATEWAY_SECRET;
  const ip = request.headers.get('cf-connecting-ip');
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/u.test(secret)) {
    return new Response('Passerelle indisponible.', { status: 503 });
  }
  if (!ip || request.headers.has('cf-worker')) {
    return new Response('Requête refusée.', { status: 403 });
  }
  const target = new URL(UPSTREAM);
  const incoming = new URL(request.url);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('x-forwarded-for');
  headers.delete('x-real-ip');
  headers.set('x-entraide-gateway-key', secret);
  headers.set('x-entraide-client-ip', ip);
  const options = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    options.body = request.body;
    options.duplex = 'half';
  }
  return send(new Request(target, options));
}

export default { fetch(request, env) { return forward(request, env); } };
