export async function applyRateLimit(binding, { key }) {
  if (!binding) {
    return { success: true, missingBinding: true };
  }

  return binding.limit({ key });
}
