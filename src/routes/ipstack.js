import { Hono } from 'hono';
import { applyRateLimit, rateLimited } from '../utils/rate-limit.js';
import { getClientIp, proxyUpstreamResponse, readJsonBody } from '../utils/http.js';

const ipstack = new Hono();

ipstack.post('/ipstack', async (c) => {
  const ipLimit = await applyRateLimit(c.env.PER_IP_RATE_LIMITER, {
    key: `ip:${getClientIp(c.req.raw)}`
  });

  if (!ipLimit.success) {
    return rateLimited(c, 'per_ip_limit_exceeded');
  }

  const body = await readJsonBody(c);
  const query = body.query || body.ip;

  if (!query) {
    return c.json({ error: 'Missing query or ip in JSON body' }, 400);
  }

  if (!c.env.IPSTACK_ACCESS_KEY) {
    return c.json({ error: 'Missing IPSTACK_ACCESS_KEY binding' }, 500);
  }

  const upstreamUrl = new URL(`https://api.ipstack.com/${encodeURIComponent(query)}`);
  upstreamUrl.searchParams.set('access_key', c.env.IPSTACK_ACCESS_KEY);

  if (body.hostname !== undefined) {
    upstreamUrl.searchParams.set('hostname', String(body.hostname));
  }

  if (body.language) {
    upstreamUrl.searchParams.set('language', body.language);
  }

  const upstreamResponse = await fetch(upstreamUrl.toString(), {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'workers-api-proxy/0.1'
    }
  });

  return proxyUpstreamResponse(upstreamResponse);
});

export default ipstack;
