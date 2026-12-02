/** Cloudflare Turnstile siteverify. A network or parse failure returns false (fail closed). */
export async function verifyTurnstile(
  secret: string,
  token: string,
  ip: string | undefined,
  fetcher: typeof fetch,
): Promise<boolean> {
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set("remoteip", ip);
    const res = await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    return ((await res.json()) as { success?: boolean }).success === true;
  } catch {
    return false;
  }
}
