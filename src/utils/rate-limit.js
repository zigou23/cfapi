export async function applyRateLimit(binding, { key }) {
  if (!binding) {
    return { success: true, missingBinding: true };
  }

  return binding.limit({ key });
}

export function rateLimited(c, code, retryAfter = '60') {
  return c.json(
    {
      error: 'Rate limit exceeded',
      code
    },
    429,
    {
      'Retry-After': retryAfter
    }
  );
}
