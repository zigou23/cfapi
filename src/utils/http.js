export function getClientIp(request) {
  return request.headers.get('cf-connecting-ip')
    || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || 'unknown';
}

export async function readJsonBody(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

export async function proxyUpstreamResponse(upstreamResponse) {
  const responseBody = await upstreamResponse.text();

  return new Response(responseBody, {
    status: upstreamResponse.status,
    headers: {
      'content-type': upstreamResponse.headers.get('content-type') || 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}
