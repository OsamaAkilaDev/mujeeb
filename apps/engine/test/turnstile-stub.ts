// Stand-in for Cloudflare's siteverify: Cloudflare's documented test secrets pass (1x) or fail (2x).
export const siteverify = async (_url: unknown, init?: RequestInit) => {
  const secret = new URLSearchParams(String(init?.body)).get("secret") ?? "";
  return Response.json({ success: secret.startsWith("1x") });
};
