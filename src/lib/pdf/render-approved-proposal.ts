import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { sectionView } from "@/lib/proposals/canonical-sections";
import { keyFigures, type KeyFigure } from "@/lib/pdf/key-figures";
import type { BodyBlock } from "@/lib/proposals/body-blocks";

const sectionKeys = ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"] as const;
const textValue = z.string().max(20_000);
const snapshotSchema = z.object({
  schemaVersion: z.literal("proposal-approval-v1"),
  organization: z.object({ displayName: z.string().trim().min(1).max(160), branding: z.record(z.string(), z.unknown()) }),
  proposal: z.object({ id: z.string().uuid(), title: z.string().trim().min(1).max(180), versionId: z.string().uuid(), versionNo: z.number().int().positive(), revision: z.number().int().nonnegative() }),
  client: z.object({ companyName: z.string().trim().min(1).max(160), contactName: z.string().trim().min(1).max(120), industry: z.string().max(120) }),
  recipient: z.discriminatedUnion("deliveryMode", [
    z.object({ deliveryMode: z.literal("export_only"), email: z.null(), emailConfirmed: z.literal(false) }),
    z.object({ deliveryMode: z.literal("email"), email: z.string().email().max(254), emailConfirmed: z.literal(true) }),
  ]),
  salesperson: z.object({ displayName: z.string().trim().min(1).max(120) }),
  facts: z.record(z.string(), z.unknown()),
  commercial: z.record(z.string(), z.unknown()),
  sections: z.array(z.object({ key: z.enum(sectionKeys), body: textValue }).strict()).length(sectionKeys.length),
  sources: z.array(z.object({ fileName: z.string().max(255), mimeType: z.string().max(100), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(5),
  submittedAtUtc: z.string().datetime({ offset: true }),
}).passthrough();

export type ApprovedProposalSnapshot = z.infer<typeof snapshotSchema>;
export type ApprovalMetadata = { approvedAt: string; approvedBy: string };

const labels: Record<(typeof sectionKeys)[number], string> = {
  executive_summary: "Executive summary", objectives: "Objectives", solution: "Solution", scope: "Scope", deliverables: "Deliverables",
  timeline: "Timeline", investment: "Investment", assumptions: "Assumptions", terms: "Terms", next_steps: "Next steps",
};

function plainText(value: string) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\r\n?/g, "\n").trim();
}

/** The cover prints "for Client" on its own line, so a title that already ends that way does not repeat it. */
function withoutClientSuffix(title: string, client: string) {
  const suffix = ` for ${client}`.toLowerCase();
  return title.toLowerCase().endsWith(suffix) ? title.slice(0, -suffix.length).trim() || title : title;
}

function font(name: string) {
  return join(process.cwd(), "src", "lib", "pdf", "fonts", name);
}

// Measurements of the default template, in points on A4.
const PAGE = { width: 595.28, height: 841.89 };
const LEFT = 56.69;
const RIGHT = 538.58;
const COLUMN = 175.75;
const COLUMN_WIDTH = RIGHT - COLUMN;
const TOP = 73.7;
const BOTTOM = 772;
const INK = "#182338";
const BODY = "#323f51";
const MUTED = "#596579";
const HAIRLINE = "#dcdfe5";
// Joined letters such as "ffi" would be copied and searched as the wrong characters.
const PLAIN_LETTERS = { features: { liga: false, clig: false, dlig: false } as unknown as PDFKit.Mixins.OpenTypeFeatures[] };

type Weight = "Light" | "Regular" | "Medium" | "SemiBold";
type Style = { size: number; line: number; rise: number; color: string; weight: Weight };
type Segment = { text: string; weight?: Weight; color?: string };
type Run = { text: string; font: string; color: string; width: number };
type Line = { runs: Run[]; width: number };
/** One unbreakable strip of the right-hand column. `keep` holds it on the same page as the next one. */
type Unit = { gap: number; height: number; keep?: boolean; divider?: boolean; repeat?: Unit; draw: (top: number) => void };

const TEXT: Style = { size: 10.5, line: 15, rise: 10.5, color: BODY, weight: "Regular" };
const NOTE: Style = { size: 9.5, line: 14, rise: 9.5, color: MUTED, weight: "Regular" };
const HEADING: Style = { ...TEXT, color: INK, weight: "SemiBold" };
const SECTION: Style = { size: 17, line: 21, rise: 15.8, color: INK, weight: "Regular" };

function channels(hex: string) {
  return [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
}

/** Mixes a colour with white (positive amount) or black (negative amount). */
function mix(hex: string, amount: number) {
  return `#${channels(hex).map((value) => Math.round(amount >= 0 ? value + (255 - value) * amount : value * (1 + amount)).toString(16).padStart(2, "0")).join("")}`;
}

/** The brand colour, darkened only as far as needed to stay readable as text on white. */
function readable(hex: string) {
  const contrast = (color: string) => {
    const [r, g, b] = channels(color).map((value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 1.05 / (0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05);
  };
  let color = hex;
  for (let step = 1; step <= 20 && contrast(color) < 4.5; step++) color = mix(hex, -step * 0.05);
  return color;
}

class Layout {
  constructor(readonly doc: PDFKit.PDFDocument, readonly brand: string, readonly shape: string, private readonly covers: (codePoint: number) => boolean) {}

  /** The template font, or Inter for a word with a character the template font lacks, such as the naira sign. */
  private face(text: string, weight: Weight) {
    return Array.from(text).every((character) => this.covers(character.codePointAt(0)!)) ? weight : weight === "SemiBold" || weight === "Medium" ? "FallbackBold" : "Fallback";
  }

  width(text: string, font: string, size: number) {
    return this.doc.font(font).fontSize(size).widthOfString(text, PLAIN_LETTERS);
  }

  wrap(segments: Segment[], style: Style, width: number): Line[] {
    const lines: Line[] = [];
    let runs: Run[] = [];
    let used = 0;
    const flush = () => { lines.push({ runs, width: runs.reduce((sum, run) => sum + run.width, 0) }); runs = []; used = 0; };
    const place = (word: string, weight: Weight, color: string) => {
      const font = this.face(word, weight);
      const last = runs.at(-1);
      const space = last ? " " : "";
      if (last && last.font === font && last.color === color) { last.text += space + word; last.width = this.width(last.text, font, style.size); }
      else {
        if (last) { last.text += " "; last.width = this.width(last.text, last.font, style.size); }
        runs.push({ text: word, font, color, width: this.width(word, font, style.size) });
      }
      used = runs.reduce((sum, run) => sum + run.width, 0);
    };
    for (const segment of segments) {
      const weight = segment.weight ?? style.weight;
      const color = segment.color ?? style.color;
      plainText(segment.text).split("\n").forEach((text, index) => {
        if (index && runs.length) flush();
        for (let word of text.split(/\s+/).filter(Boolean)) {
          const size = () => this.width(word, this.face(word, weight), style.size);
          if (runs.length && used + this.width(" ", weight, style.size) + size() > width) flush();
          while (size() > width) {
            const characters = Array.from(word);
            let count = characters.length - 1;
            while (count > 1 && this.width(characters.slice(0, count).join(""), this.face(word, weight), style.size) > width) count--;
            place(characters.slice(0, count).join(""), weight, color);
            flush();
            word = characters.slice(count).join("");
          }
          place(word, weight, color);
        }
      });
    }
    if (runs.length || !lines.length) flush();
    return lines;
  }

  line(line: Line, x: number, baseline: number, size: number) {
    for (const run of line.runs) {
      this.doc.font(run.font).fontSize(size).fillColor(run.color).text(run.text, x, baseline, { ...PLAIN_LETTERS, lineBreak: false, baseline: "alphabetic" });
      x += run.width;
    }
  }

  lines(lines: Line[], x: number, top: number, style: Style, right?: number) {
    lines.forEach((line, index) => this.line(line, right === undefined ? x : right - line.width, top + style.rise + index * style.line, style.size));
  }

  /** One line for the running header and footer, shortened with an ellipsis only when a name is too long to fit. */
  fit(text: string, style: Style, width: number, suffix = ""): Line {
    const characters = Array.from(plainText(text).replace(/\s+/g, " "));
    let line = this.wrap([{ text: characters.join("") + suffix }], style, Infinity)[0]!;
    while (line.width > width && characters.length > 1) { characters.pop(); line = this.wrap([{ text: `${characters.join("").trim()}…${suffix}` }], style, Infinity)[0]!; }
    return line;
  }

  rule(x: number, y: number, weight: number, color: string) {
    this.doc.moveTo(x, y).lineTo(RIGHT, y).lineWidth(weight).strokeColor(color).stroke();
  }

  /** Text that may continue on the next page, but never leaves one line alone on either side. */
  paragraph(segments: Segment[], style: Style, gap: number, indent = 0, marker?: (top: number) => void): Unit[] {
    const lines = this.wrap(segments, style, COLUMN_WIDTH - indent);
    return lines.map((line, index) => ({
      gap: index ? 0 : gap, height: style.line,
      keep: index < lines.length - 1 && (lines.length <= 3 || index === 0 || index === lines.length - 2),
      draw: (top) => { if (!index) marker?.(top); this.lines([line], COLUMN + indent, top, style); },
    }));
  }

  list(block: Extract<BodyBlock, { type: "list" }>, gap: number, excluded: boolean): Unit[] {
    const items = block.items.map((item, index) => this.paragraph([{ text: item }], TEXT, index ? (block.ordered ? 4 : 2.55) : gap, block.ordered ? 25.5 : 14.17, (top) => {
      if (block.ordered) this.lines(this.wrap([{ text: String(block.start + index), weight: "Medium", color: this.brand }], TEXT, 24), COLUMN, top, TEXT);
      else if (excluded) this.doc.moveTo(COLUMN, top + 7).lineTo(COLUMN + 6, top + 7).lineWidth(0.9).strokeColor(MUTED).stroke();
      else this.doc.rect(COLUMN, top + 6, 3.2, 3.2).fill(this.brand);
    }));
    // A list never leaves a single item behind or carries only its last item over.
    if (items.length > 1) { items[0]!.at(-1)!.keep = true; items.at(-2)!.at(-1)!.keep = true; }
    return items.flat();
  }

  divider(): Unit {
    return { gap: 8.2, height: 0.5, keep: true, divider: true, draw: (top) => this.rule(COLUMN, top, 0.5, HAIRLINE) };
  }

  table(head: string[], rows: { cells: string[]; detail?: string; total?: boolean }[], gap: number): Unit[] {
    const spacing = 18;
    const total: Style = { size: 11.5, line: 16, rise: 11.5, color: INK, weight: "SemiBold" };
    const measure = (text: string, style: Style) => Math.max(...this.wrap([{ text }], style, 230).map((line) => line.width));
    const widths = head.map((title, column) => column === 0 ? 0 : Math.max(measure(title, NOTE), ...rows.map((row) => row.cells[column] ? measure(row.cells[column]!, row.total ? total : TEXT) : 0)) + 0.5);
    widths[0] = COLUMN_WIDTH - widths.slice(1).reduce((sum, width) => sum + width + spacing, 0);
    const row = (cells: string[], style: Style, pad: number, after: (bottom: number) => void, before = 0, detail = ""): Unit => {
      const wrapped = cells.map((text, column) => this.wrap([{ text, color: style === total && column ? this.brand : undefined }], style, widths[column]!));
      const note = detail ? this.wrap([{ text: detail }], NOTE, widths[0]!) : [];
      const height = Math.max(wrapped[0]!.length * style.line + note.length * NOTE.line, ...wrapped.slice(1).map((lines) => lines.length * style.line)) + pad * 2;
      return { gap: before, height, draw: (top) => {
        let right = COLUMN + widths[0]!;
        wrapped.forEach((lines, column) => {
          if (column) right += spacing + widths[column]!;
          if (cells[column]) this.lines(lines, COLUMN, top + pad, style, column ? right : undefined);
        });
        this.lines(note, COLUMN, top + pad + wrapped[0]!.length * style.line, NOTE);
        after(top + height);
      } };
    };
    const line = (bottom: number) => this.rule(COLUMN, bottom, 0.5, HAIRLINE);
    const units: Unit[] = [];
    let header: Unit | undefined;
    if (head.some(Boolean)) {
      header = row(head, { ...NOTE, line: 13 }, 2.4, line, gap);
      header.keep = true;
      units.push(header);
    }
    rows.forEach((item, index) => {
      const strong = rows[index + 1]?.total;
      const last = index === rows.length - 1;
      units.push({ ...row(item.cells, item.total ? total : TEXT, item.total ? 8 : 4.96, (bottom) => { if (strong) this.rule(COLUMN, bottom, 1.2, this.brand); else if (!last) line(bottom); }, !header && !index ? gap : 0, item.detail), keep: index === 0 || index === rows.length - 2, repeat: header });
    });
    // Money tables stay on one page; only a very long one continues, with its header repeated.
    if (units.reduce((sum, unit) => sum + unit.height, 0) < 420) units.forEach((unit, index) => { unit.keep = index < units.length - 1; });
    return units;
  }

  figures(figures: KeyFigure[]): Unit {
    const cell = (COLUMN_WIDTH - 2 * 16) / 3;
    let size = 25;
    while (size > 14 && figures.some((figure) => this.width(figure.value, "Light", size) > cell)) size--;
    const value: Style = { size, line: 30, rise: 25, color: this.brand, weight: "Light" };
    const label: Style = { size: 9.5, line: 13, rise: 9.5, color: BODY, weight: "Regular" };
    const labels = figures.map((figure) => this.wrap([{ text: figure.label }], label, cell));
    return { gap: 0, height: 32.5 + Math.max(...labels.map((lines) => lines.length)) * 13, keep: true, draw: (top) => figures.forEach((figure, index) => {
      const x = COLUMN + index * (cell + 16);
      this.lines(this.wrap([{ text: figure.value }], value, cell + 1), x, top, value);
      this.lines(labels[index]!, x, top + 32.5, label);
    }) };
  }

  mark(x: number, bottom: number, scale: number, name: string, size: number, gap: number, width: number) {
    [8, 11, 14].forEach((height, index) => this.doc.rect(x + index * 5 * scale, bottom - height * scale, 3.4 * scale, height * scale).fill(this.shape));
    const style: Style = { size, line: size * 1.3, rise: size, color: INK, weight: size > 10 ? "SemiBold" : "Medium" };
    this.line(this.fit(name, style, width), x + gap, bottom, size);
  }
}

const DIVIDED = new Set(["objectives", "solution", "timeline"]);
const STAGE = /^((?:weeks?|phase|stage|step|months?|days?)\s+\d+(?:\s*(?:-|–|to|and|&)\s*\d+)?)\s*[-–—:]\s*(\S.*)$/i;
const LEAD = /^(\p{Lu}[^.:;!?\n]{1,60}:)\s+(\S[\s\S]*)$/u;

/** Lays out approved text. Styling follows its structure; the words are never changed. */
function textUnits(layout: Layout, key: string, body: string, source: BodyBlock[]): Unit[] {
  // An opening sentence that leads into a list is text, not a title, and keeps its colon.
  const opening = source[0];
  const sentence = opening?.type === "heading" && source[1]?.type === "list" && (key === "assumptions" || /\bfollowing\b/i.test(opening.text));
  if (sentence) source = [{ type: "paragraph", text: body.includes(`${opening.text}:`) ? `${opening.text}:` : opening.text }, ...source.slice(1)];
  // A short unpunctuated line directly above a list is that list's title.
  const blocks = source.map((block, index): BodyBlock => block.type === "paragraph" && source[index + 1]?.type === "list" && !(sentence && !index) && block.text.length <= 70 && !/[\n.,;:!?]$|\n/.test(block.text) ? { type: "heading", text: block.text } : block);
  const leads = blocks.filter((block) => block.type === "paragraph" && LEAD.test(block.text)).length >= 2;
  const groups: Unit[][] = [];
  let current: Unit[] = [];
  let titled = false;
  let excluded = false;
  let indent = 0;
  const start = () => { if (current.length) groups.push(current); current = []; };
  blocks.forEach((block, index) => {
    const previous = blocks[index - 1]?.type;
    if (block.type === "heading") {
      if (titled && DIVIDED.has(key)) { start(); current.push(layout.divider()); }
      else start();
      const gap = !index ? 0 : titled && DIVIDED.has(key) ? 8.3 : titled || previous === "list" ? 16 : 8.5;
      const stage = block.text.match(STAGE);
      indent = stage ? 68 : 0;
      const title = layout.paragraph([{ text: stage ? stage[2]! : block.text }], HEADING, gap, indent, stage ? (top) => layout.lines(layout.wrap([{ text: stage[1]!, weight: "Medium", color: layout.brand }], TEXT, 64), COLUMN, top, TEXT) : undefined);
      title.forEach((unit) => { unit.keep = true; });
      current.push(...title);
      excluded = /^(?:excluded|excludes|exclusions|not included|out of scope)\b/i.test(block.text);
      titled = true;
      return;
    }
    if (block.type === "list") { current.push(...layout.list(block, !index ? 0 : previous === "heading" ? 5.6 : 9.8, excluded)); return; }
    const lead = leads ? block.text.match(LEAD) : null;
    if (lead) {
      start();
      if (index && blocks[index - 1]!.type === "paragraph" && LEAD.test((blocks[index - 1] as { text: string }).text)) current.push(layout.divider());
      current.push(...layout.paragraph([{ text: lead[1]!, weight: "SemiBold", color: INK }, { text: lead[2]! }], TEXT, !index ? 0 : current.length ? 8.3 : 8.5));
      return;
    }
    const closing = index === blocks.length - 1 && index > 0 && previous !== "heading" && (titled || previous === "list") && key !== "timeline";
    if (closing && current.length) current.at(-1)!.keep = true;
    current.push(...layout.paragraph([{ text: block.text }], closing ? NOTE : TEXT, !index ? 0 : previous === "heading" ? 0 : closing ? (DIVIDED.has(key) ? 16 : 10.5) : 8.5, previous === "heading" ? indent : 0));
  });
  start();
  // A short titled group moves to the next page as a whole.
  for (const group of groups) if (group.reduce((sum, unit) => sum + unit.gap + unit.height, 0) < 120) group.forEach((unit, index) => { if (index < group.length - 1) unit.keep = true; });
  return groups.flat();
}

function sectionUnits(layout: Layout, key: string, body: string, commercial: unknown, timeline: string): Unit[] {
  const content = sectionView(key, body, commercial);
  if (content.type === "text") {
    const units = textUnits(layout, key, body, content.blocks);
    const figures = key === "executive_summary" ? keyFigures(body, timeline) : [];
    if (!figures.length || !units.length) return units;
    units[0]!.gap = 20;
    return [layout.figures(figures), ...units];
  }
  const notes = (texts: string[], gap: number) => texts.flatMap((text, index) => layout.paragraph([{ text }], NOTE, index ? 4 : gap));
  if (content.type === "investment") {
    const { rows, adjustments, total, notes: statements } = content.view;
    if (!total) return statements.flatMap((text, index) => layout.paragraph([{ text }], TEXT, index ? 8.5 : 0));
    const table = layout.table(rows.length ? ["Item", "Amount"] : ["", ""], [
      ...rows.map((row) => ({ cells: [row.label, row.amount], detail: row.quantity > 1 ? `${row.quantity.toLocaleString("en-US")} × ${row.unit}` : undefined })),
      ...adjustments.map((row) => ({ cells: [row.label, row.amount] })),
      { cells: [total.label, total.amount], total: true },
    ], 0);
    if (statements.length) table.at(-1)!.keep = true;
    return [...table, ...notes(statements, 4)];
  }
  const { milestones, conditions, missing } = content.view;
  const units: Unit[] = [];
  const title = (text: string) => units.push(...layout.paragraph([{ text }], HEADING, units.length ? 16 : 0).map((unit) => ({ ...unit, keep: true })));
  if (milestones.length) {
    title("Payment schedule");
    const amounts = milestones.some((item) => item.amount);
    units.push(...layout.table(["Milestone", "Share", ...(amounts ? ["Amount"] : [])], milestones.map((item) => ({ cells: [item.label, `${item.percent}%`, ...(amounts ? [item.amount] : [])] })), 2));
  }
  if (conditions.length) {
    title("Commercial conditions");
    units.push(...layout.list({ type: "list", ordered: false, start: 1, items: conditions }, 5.6, false));
  }
  return [...units, ...notes(missing, units.length ? 10.5 : 0)];
}

/** Flows every section down the two columns, adding pages only where the content needs them. */
function drawSections(layout: Layout, sections: { title: string; units: Unit[] }[]) {
  const { doc } = layout;
  const capacity = BOTTOM - TOP - 30;
  let y = BOTTOM;
  const addPage = () => { doc.addPage(); y = TOP; };
  const chain = (units: Unit[], from: number) => {
    let height = units[from]!.height;
    for (let index = from; units[index]!.keep && units[index + 1]; index++) height += units[index + 1]!.gap + units[index + 1]!.height;
    return height > capacity ? units[from]!.height : height;
  };
  sections.forEach(({ title, units }, sectionIndex) => {
    const heading = layout.wrap([{ text: title }], SECTION, COLUMN - LEFT - 8);
    const whole = units.reduce((sum, unit, index) => sum + (index ? unit.gap : 0) + unit.height, 0);
    const first = Math.max(chain(units, 0), heading.length * SECTION.line, Math.min(whole, 76));
    if (!sectionIndex || y + 28.35 + 14.17 + first > BOTTOM) addPage(); else y += 28.35;
    layout.rule(LEFT, y, 0.6, INK);
    y += 14.17;
    layout.lines(heading, LEFT, y, SECTION);
    const headingBottom = y + heading.length * SECTION.line;
    const sectionPage = doc.bufferedPageRange().count;
    let atTop = true;
    units.forEach((unit, index) => {
      const gap = atTop ? 0 : unit.gap;
      if (!atTop && y + gap + chain(units, index) > BOTTOM) {
        addPage();
        layout.lines(layout.wrap([{ text: title, color: MUTED }], SECTION, COLUMN - LEFT - 8), LEFT, y, SECTION);
        layout.lines(layout.wrap([{ text: "continued" }], NOTE, COLUMN - LEFT), LEFT, y + heading.length * SECTION.line, NOTE);
        if (unit.repeat) { unit.repeat.draw(y); y += unit.repeat.height; }
        atTop = true;
      }
      if (unit.divider && atTop) return;
      if (!atTop) y += unit.gap;
      unit.draw(y);
      y += unit.height;
      atTop = false;
    });
    if (doc.bufferedPageRange().count === sectionPage) y = Math.max(y, headingBottom);
  });
}

function drawCover(layout: Layout, cover: { brandName: string; title: string; client: string; details: { label: string; values: string[] }[] }) {
  const { doc, shape } = layout;
  const bar = 85.34;
  [{ color: mix(shape, 0.775), height: 175.75 }, { color: mix(shape, 0.415), height: 283.46 }, { color: shape, height: 391.18 }]
    .forEach((item, index) => doc.rect(PAGE.width - 85.04 * (3 - index), PAGE.height - item.height, bar, item.height).fill(item.color));
  layout.mark(LEFT, 76.54, 1, cover.brandName, 11, 20, RIGHT - LEFT - 20);
  // A long title steps down in size so it stays clear of the cover shapes.
  let size = 38;
  let title = layout.wrap([{ text: cover.title }], { ...SECTION, size, weight: "Light" }, RIGHT - LEFT);
  while (size > 24 && title.length > (size > 32 ? 3 : 4)) { size -= 2; title = layout.wrap([{ text: cover.title }], { ...SECTION, size, weight: "Light" }, RIGHT - LEFT); }
  const leading = size * 1.16;
  title.forEach((line, index) => layout.line(line, LEFT, 196.7 + index * leading, size));
  const client: Style = { size: 17, line: 23, rise: 0, color: layout.brand, weight: "Regular" };
  layout.lines(layout.wrap([{ text: `for ${cover.client}` }], client, RIGHT - LEFT), LEFT, 196.7 + (title.length - 1) * leading + 33.3, client);
  const value: Style = { size: 10.5, line: 14, rise: 10.5, color: INK, weight: "Medium" };
  const details = cover.details.map((item) => ({ label: item.label, lines: item.values.flatMap((text) => layout.wrap([{ text }], value, PAGE.width - bar * 3 - LEFT - 24)) }));
  let y = 779.53 - details.reduce((sum, item) => sum + 14 + item.lines.length * 14, 0) - (details.length - 1) * 11.34;
  for (const item of details) {
    layout.lines(layout.wrap([{ text: item.label }], NOTE, 200), LEFT, y, NOTE);
    layout.lines(item.lines, LEFT, y + 14, value);
    y += 14 + item.lines.length * 14 + 11.34;
  }
}

export async function renderApprovedProposalPdf(input: unknown, approvedContentHash: string, approval: ApprovalMetadata): Promise<Buffer> {
  if (!/^[a-f0-9]{64}$/.test(approvedContentHash)) throw new Error("Approved content hash is invalid.");
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new Error("Frozen proposal snapshot does not match the PDF template contract.");
  if (!approval || typeof approval.approvedAt !== "string" || typeof approval.approvedBy !== "string" || !approval.approvedBy.trim() || approval.approvedBy.length > 120) throw new Error("Immutable approval metadata is invalid.");
  const snapshot = parsed.data;
  if (new Set(snapshot.sections.map((section) => section.key)).size !== sectionKeys.length) throw new Error("Frozen proposal contains duplicate or missing sections.");
  const sections = new Map(snapshot.sections.map((section) => [section.key, section]));
  const totalTextLength = snapshot.sections.reduce((sum, item) => sum + item.body.length, 0);
  if (totalTextLength > 100_000) throw new Error("Frozen proposal exceeds the PDF text limit.");
  const primary = snapshot.organization.branding.primaryColor;
  const shape = typeof primary === "string" && /^#[0-9a-fA-F]{6}$/.test(primary) ? primary : "#14324a";
  const approvalDate = new Date(approval.approvedAt);
  if (!Number.isFinite(approvalDate.getTime())) throw new Error("Approval timestamp is invalid.");
  for (const key of sectionKeys) if (key !== "investment" && !plainText(sections.get(key)!.body)) throw new Error(`Frozen section ${key} is empty.`);

  const fonts = await Promise.all(Object.entries({
    Light: "HankenGrotesk-Light.ttf", Regular: "HankenGrotesk-Regular.ttf", Medium: "HankenGrotesk-Medium.ttf", SemiBold: "HankenGrotesk-SemiBold.ttf",
    Fallback: "Inter-Regular.ttf", FallbackBold: "Inter-SemiBold.ttf",
  }).map(async ([name, file]) => [name, await readFile(font(file))] as const));
  const brandName = plainText(snapshot.organization.displayName);
  const clientName = plainText(snapshot.client.companyName);
  // The approved snapshot hash is checked and stored with the PDF record. It is not written into the client's document.
  const doc = new PDFDocument({
    size: "A4", margin: 0, bufferPages: true, lang: "en",
    info: { Title: plainText(snapshot.proposal.title), Author: brandName, Subject: `Proposal for ${clientName}`, Creator: brandName, Producer: "PDFKit", CreationDate: approvalDate, ModDate: approvalDate },
  });
  for (const [name, data] of fonts) doc.registerFont(name, data);
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer | Uint8Array) => chunks.push(Buffer.from(chunk)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const template = (doc.font("Regular") as unknown as { _font: { font: { hasGlyphForCodePoint(codePoint: number): boolean } } })._font.font;
  const layout = new Layout(doc, readable(shape), shape, (codePoint) => template.hasGlyphForCodePoint(codePoint));

  drawCover(layout, {
    brandName, client: clientName, title: withoutClientSuffix(plainText(snapshot.proposal.title), clientName),
    details: [
      { label: "Prepared for", values: [snapshot.client.contactName, snapshot.client.industry].filter((value) => plainText(value)) },
      { label: "Prepared by", values: [snapshot.salesperson.displayName] },
      { label: "Approved by", values: [approval.approvedBy] },
      { label: "Approved", values: [approvalDate.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })] },
      { label: "Proposal", values: [`Version ${snapshot.proposal.versionNo}`] },
    ],
  });
  drawSections(layout, sectionKeys.map((key) => ({ title: labels[key], units: sectionUnits(layout, key, sections.get(key)!.body, snapshot.commercial, sections.get("timeline")!.body) })));

  const pages = doc.bufferedPageRange();
  const footer: Style = { ...NOTE, size: 9 };
  for (let i = 1; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    layout.mark(LEFT, 49.6, 0.714, brandName, 9, 15, RIGHT - LEFT - 15);
    layout.line(layout.fit(clientName, footer, 400, `, Version ${snapshot.proposal.versionNo}`), LEFT, 806.5, 9);
    const number = layout.fit(`${i + 1} of ${pages.count}`, footer, 80);
    layout.line(number, RIGHT - number.width, 806.5, 9);
  }
  doc.end();
  const output = await finished;
  if (output.byteLength < 1000 || output.byteLength > 20 * 1024 * 1024 || !output.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Rendered PDF failed its size or file-signature checks.");
  return output;
}
