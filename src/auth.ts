const encoder = new TextEncoder();

/** Compare fixed-size digests so the comparison time does not depend on the secret. */
async function constantTimeEqual(actual: string, expected: string): Promise<boolean> {
  const [actualDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(actual)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(actualDigest);
  const b = new Uint8Array(expectedDigest);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

/** Validate `Authorization: Bearer <API_KEY>` without forwarding it upstream. */
export async function isAuthorized(authorization: string | null, apiKey: string): Promise<boolean> {
  if (!authorization || !apiKey) return false;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(authorization.trim());
  if (!match?.[1]) return false;
  return constantTimeEqual(match[1], apiKey);
}
