export type BodyBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; start: number; items: string[] };

function inline(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").trim();
}

function isHeading(line: string, next: string | undefined): boolean {
  if (line.length > 100) return false;
  if (/^#{1,4}\s+\S/.test(line) || /^\*\*[^*]+\*\*:?$/.test(line)) return true;
  if (/[.;,]$/.test(line) || !next?.trim()) return false;
  if (/^(?:weeks?|phase|stage|step|months?|days?)\s+\d+\b/i.test(line)) return true;
  if (line.endsWith(":") && /^\s*(?:[-–—*•]|\d{1,2}[.)])\s+/.test(next)) return true;
  return /[A-Z]{3}/.test(line) && line === line.toUpperCase();
}

/** Turns stored section text into the blocks that the editor, preview and PDF all render. */
export function bodyBlocks(body: string): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => { if (paragraph.length) blocks.push({ type: "paragraph", text: paragraph.join("\n") }); paragraph = []; };
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line) { flush(); return; }
    const next = lines.slice(index + 1).find((item) => item.trim());
    const bullet = line.match(/^[-–—*•]\s+(.+)$/);
    const numbered = line.match(/^(\d{1,2})[.)]\s+(.+)$/);
    if (bullet || numbered) {
      flush();
      const last = blocks.at(-1);
      const text = inline((bullet?.[1] ?? numbered?.[2])!);
      if (last?.type === "list" && last.ordered === Boolean(numbered)) last.items.push(text);
      else blocks.push({ type: "list", ordered: Boolean(numbered), start: numbered ? Number(numbered[1]) : 1, items: [text] });
    } else if (isHeading(line, next)) {
      flush();
      blocks.push({ type: "heading", text: inline(line.replace(/^#{1,4}\s+/, "")).replace(/:$/, "") });
    } else paragraph.push(inline(line));
  });
  flush();
  return blocks;
}
