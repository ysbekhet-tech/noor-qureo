const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
];

export default {
  async fetch(request, env) {
    const origin = String(env.ORIGIN_URL || '').replace(/\/+$/, '');
    if (!origin) {
      return new Response('ORIGIN_URL is not configured', { status: 500 });
    }

    const incoming = new URL(request.url);
    const target = new URL(origin + incoming.pathname + incoming.search);

    const headers = new Headers(request.headers);
    headers.set('Host', target.host);
    headers.set('X-Forwarded-Proto', 'https');
    headers.set('X-Forwarded-Host', incoming.host);
    headers.set('X-Forwarded-For', request.headers.get('cf-connecting-ip') || incoming.hostname);

    const init = {
      method: request.method,
      headers,
      redirect: 'manual',
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = request.body;
    }

    let upstream;
    try {
      upstream = await fetch(target.toString(), init);
    } catch {
      return new Response('Origin unreachable', { status: 502 });
    }

    const outHeaders = new Headers(upstream.headers);
    for (const name of HOP_BY_HOP) outHeaders.delete(name);

    const location = outHeaders.get('location');
    if (location && location.startsWith(origin)) {
      outHeaders.set('location', location.replace(origin, `https://${incoming.host}`));
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders,
    });
  },
};
