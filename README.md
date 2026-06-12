# Workers API Proxy

Cloudflare Workers + Hono API proxy, ready for GitHub deployment.

## API

POST `https://xx.domain.com/api/ip/ip-api`

Body:

```json
{
  "query": "24.48.0.1"
}
```

Optional fields:

```json
{
  "query": "24.48.0.1",
  "fields": "66846719",
  "lang": "en"
}
```

POST `https://xx.domain.com/api/ip/ipstack`

Body:

```json
{
  "query": "223.5.5.5"
}
```

Optional fields:

```json
{
  "query": "223.5.5.5",
  "hostname": 1,
  "language": "en"
}
```

## Rate Limiting Binding

`wrangler.toml` defines two Rate Limiting bindings with `unsafe.bindings`:

- `PER_IP_RATE_LIMITER`: every client IP can call 25 times per 60 seconds.
- `IP_API_GLOBAL_RATE_LIMITER`: all calls to `ip-api.com` share 45 calls per 60 seconds.

```toml
[[unsafe.bindings]]
name = "PER_IP_RATE_LIMITER"
type = "ratelimit"
namespace_id = "1001"
simple = { limit = 25, period = 60 }
```

The function pattern is:

```js
const { success } = await env.PER_IP_RATE_LIMITER.limit({
  key: `ip:${clientIp}`
});

if (!success) {
  return new Response('Rate limit exceeded', { status: 429 });
}
```

For an upstream-global limit, use a fixed key:

```js
const { success } = await env.IP_API_GLOBAL_RATE_LIMITER.limit({
  key: 'upstream:ip-api.com'
});
```

## Environment Variables

`ipstack` uses a secret binding named `IPSTACK_ACCESS_KEY`.

For local development, create `.dev.vars`:

```bash
IPSTACK_ACCESS_KEY=your_real_access_key
```

For Cloudflare GitHub deployment, add the same key in:

`Workers & Pages` -> your Worker -> `Settings` -> `Variables and Secrets`

## Custom Domain

In `wrangler.toml`, replace the commented route with your real domain:

```toml
routes = [
  { pattern = "xx.domain.com/api/*", custom_domain = true }
]
```

Then deploy from Cloudflare's GitHub integration or run:

```bash
npm install
npm run deploy
```
