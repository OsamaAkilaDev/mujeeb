const MAX_TOKENS = 500;
const tokens = (s: string) => s.split(/\s+/).filter(Boolean).length * 1.3;

/** Split at headings, pack sentences to ~500 tokens, repeat the heading and overlap one sentence. */
export function chunk(markdown: string): string[] {
  const out: string[] = [];
  for (const section of markdown.split(/^(?=#{1,6} )/m)) {
    const [first = "", ...rest] = section.trim().split("\n");
    const hasHeading = /^#{1,6} /.test(first);
    const heading = hasHeading ? first : "";
    const body = (hasHeading ? rest : [first, ...rest]).join("\n").trim();
    if (!body) continue;
    const sentences = body.split(/(?<=[.!?؟۔])\s+|\n{2,}/).filter(Boolean);
    let cur: string[] = [];
    const flush = () => out.push([heading, cur.join(" ")].filter(Boolean).join("\n\n"));
    for (const s of sentences) {
      if (cur.length && tokens(heading + cur.join(" ") + s) > MAX_TOKENS) {
        flush();
        cur = [cur[cur.length - 1] as string];
      }
      cur.push(s);
    }
    flush();
  }
  return out;
}
