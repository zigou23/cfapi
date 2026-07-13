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

POST `https://api.qsim.top/api/txt`

Body:

```json
{
  "title": "optional title",
  "content": "temporary text",
  "password": "optional password",
  "expiry": "1h",
  "maxReads": 1,
  "burnAfterRead": false,
  "contentType": "text"
}
```

Response:

```json
{
  "code": "Ab3x9",
  "deleteToken": "delete-token",
  "expiresAt": "2026-06-15T13:00:00.000Z",
  "maxReads": 1,
  "burnAfterRead": false,
  "contentType": "text",
  "hasPassword": true,
  "size": 14
}
```

GET `https://api.qsim.top/api/txt/Ab3x9`

If the entry has a password, this returns metadata with `passwordRequired: true` and does not decrement remaining reads.

POST `https://api.qsim.top/api/txt/Ab3x9/read`

Body:

```json
{
  "password": "optional password"
}
```

Successful reads decrement `remainingReads` by 1. Wrong passwords do not decrement reads. When remaining reads reach 0, the entry is deleted from KV after that successful response; later reads return an error.

Passwords are limited to 128 characters. Set `burnAfterRead` to `true` to force a one-read limit, delete the KV entry immediately after the first successful read, and mark the response so clients never cache its content.

DELETE `https://api.qsim.top/api/txt/Ab3x9`

Body:

```json
{
  "deleteToken": "delete-token"
}
```

## Rate Limiting Binding

`wrangler.toml` defines Rate Limiting bindings with `unsafe.bindings`:

- `PER_IP_RATE_LIMITER`: every client IP can call 25 times per 60 seconds.
- `IP_API_GLOBAL_RATE_LIMITER`: all calls to `ip-api.com` share 45 calls per 60 seconds.
- `TXT_CREATE_RATE_LIMITER`: every client IP can create 2 TXT entries per 60 seconds.
- `TXT_READ_RATE_LIMITER`: every client IP can read 2 TXT entries per 60 seconds.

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

The KV temporary store uses a KV namespace binding named `TEMP_KV`. Create the namespace and replace the placeholder id in `wrangler.toml` before deploying:

```bash
wrangler kv namespace create TEMP_KV
```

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
