import { Hono } from 'hono';
import { applyRateLimit, rateLimited } from '../utils/rate-limit.js';
import { getClientIp, proxyUpstreamResponse, readJsonBody } from '../utils/http.js';

const ipApi = new Hono();
const IP_API_FIELDS = '66846719';

ipApi.post('/ip-api', async (c) => {
  const ipLimit = await applyRateLimit(c.env.PER_IP_RATE_LIMITER, {
    key: `ip:${getClientIp(c.req.raw)}`
  });

  if (!ipLimit.success) {
    return rateLimited(c, 'per_ip_limit_exceeded');
  }

  const upstreamLimit = await applyRateLimit(c.env.IP_API_GLOBAL_RATE_LIMITER, {
    key: 'upstream:ip-api.com'
  });

  if (!upstreamLimit.success) {
    return rateLimited(c, 'upstream_limit_exceeded');
  }

  const body = await readJsonBody(c);
  const query = body.query || body.ip;

  if (!query) {
    return c.json({ error: 'Missing query or ip in JSON body' }, 400);
  }

  const upstreamUrl = new URL(`http://ip-api.com/json/${encodeURIComponent(query)}`);
  upstreamUrl.searchParams.set('fields', body.fields || IP_API_FIELDS);
  upstreamUrl.searchParams.set('lang', body.lang || 'en');

  const upstreamResponse = await fetch(upstreamUrl.toString(), {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'workers-api-proxy/0.1'
    }
  });

  return proxyUpstreamResponse(upstreamResponse);
});

export default ipApi;
