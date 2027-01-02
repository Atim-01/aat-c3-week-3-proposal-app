import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { sectionView } from "@/lib/proposals/canonical-sections";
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

function font(name: string) {
  return join(process.cwd(), "src", "lib", "pdf", "fonts", name);
}

const LEFT = 55;
const WIDTH = 485;
type Column = { width: number; align: "left" | "right" };
type Row = { cells: string[]; style?: "head" | "total" };

function ensureSpace(doc: PDFKit.PDFDocument, height: number) {
  if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

function drawTable(doc: PDFKit.PDFDocument, columns: Column[], rows: Row[], brand: string) {
  for (const row of rows) {
    const strong = row.style !== undefined;
    doc.font(strong ? "LiberationBold" : "Liberation").fontSize(row.style === "total" ? 12 : 10);
    const cells = row.cells.map(plainText);
    const height = Math.max(...cells.map((cell, index) => doc.heightOfString(cell || " ", { width: columns[index]!.width - 12 }))) + 11;
    ensureSpace(doc, row.style === "head" ? height * 2 : height);
    const top = doc.y;
    if (strong) doc.rect(LEFT, top, WIDTH, height).fill("#f3f5f8");
    doc.fillColor(strong ? brand : "#1b2630");
    let x = LEFT;
    cells.forEach((cell, index) => {
      const column = columns[index]!;
      if (cell) doc.text(cell, x + 6, top + 5.5, { width: column.width - 12, align: column.align });
      x += column.width;
    });
    doc.moveTo(LEFT, top + height).lineTo(LEFT + WIDTH, top + height).lineWidth(0.5).strokeColor("#d8e0e5").stroke();
    doc.x = LEFT;
    doc.y = top + height;
  }
  doc.moveDown(0.6);
}

function subheading(doc: PDFKit.PDFDocument, text: string) {
  ensureSpace(doc, 34);
  doc.fillColor("#1b2630").font("LiberationBold").fontSize(10.5).text(plainText(text), LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.25);
}

function drawBlocks(doc: PDFKit.PDFDocument, blocks: BodyBlock[]) {
  for (const block of blocks) {
    if (block.type === "heading") { subheading(doc, block.text); continue; }
    doc.fillColor("#1b2630").font("Liberation").fontSize(10);
    if (block.type === "paragraph") doc.text(plainText(block.text), LEFT, doc.y, { width: WIDTH, lineGap: 3 });
    else block.items.forEach((item, index) => {
      ensureSpace(doc, 16);
      const top = doc.y;
      doc.text(block.ordered ? `${block.start + index}.` : "•", LEFT + 4, top, { lineBreak: false });
      doc.text(plainText(item), LEFT + 22, top, { width: WIDTH - 22, lineGap: 3 });
    });
    doc.x = LEFT;
    doc.moveDown(0.45);
  }
}

function drawSection(doc: PDFKit.PDFDocument, key: string, body: string, commercial: unknown, brand: string) {
  const content = sectionView(key, body, commercial);
  if (content.type === "text") { drawBlocks(doc, content.blocks); return; }
  if (content.type === "investment") {
    const { rows, adjustments, total, notes } = content.view;
    const quantities = rows.some((row) => row.quantity > 1);
    const columns: Column[] = quantities
      ? [{ width: 215, align: "left" }, { width: 40, align: "right" }, { width: 110, align: "right" }, { width: 120, align: "right" }]
      : rows.length ? [{ width: 345, align: "left" }, { width: 140, align: "right" }] : [{ width: 205, align: "left" }, { width: 280, align: "right" }];
    const line = (label: string, amount: string) => quantities ? [label, "", "", amount] : [label, amount];
    if (total) drawTable(doc, columns, [
      ...(rows.length ? [{ cells: quantities ? ["Item", "Qty", "Unit price", "Amount"] : ["Item", "Amount"], style: "head" as const }] : []),
      ...rows.map((row) => ({ cells: quantities ? [row.label, String(row.quantity), row.unit, row.amount] : [row.label, row.amount] })),
      ...adjustments.map((row) => ({ cells: line(row.label, row.amount) })),
      { cells: line(total.label, total.amount), style: "total" as const },
    ], brand);
    drawBlocks(doc, notes.map((text) => ({ type: "paragraph", text })));
    return;
  }
  const { milestones, conditions, missing } = content.view;
  if (milestones.length) {
    subheading(doc, "Payment schedule");
    drawTable(doc, [{ width: 285, align: "left" }, { width: 60, align: "right" }, { width: 140, align: "right" }], [
      { cells: ["Milestone", "Share", milestones.some((item) => item.amount) ? "Amount" : ""], style: "head" },
      ...milestones.map((item) => ({ cells: [item.label, `${item.percent}%`, item.amount] })),
    ], brand);
  }
  if (conditions.length) {
    subheading(doc, "Commercial conditions");
    drawBlocks(doc, [{ type: "list", ordered: false, start: 1, items: conditions }]);
  }
  drawBlocks(doc, missing.map((text) => ({ type: "paragraph", text })));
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
  const brand = typeof snapshot.organization.branding.primaryColor === "string" && /^#[0-9a-fA-F]{6}$/.test(snapshot.organization.branding.primaryColor)
    ? snapshot.organization.branding.primaryColor : "#14324a";
  const accent = typeof snapshot.organization.branding.accentColor === "string" && /^#[0-9a-fA-F]{6}$/.test(snapshot.organization.branding.accentColor)
    ? snapshot.organization.branding.accentColor : "#187e83";
  const approvalDate = new Date(approval.approvedAt);
  if (!Number.isFinite(approvalDate.getTime())) throw new Error("Approval timestamp is invalid.");

  const regular = await readFile(font("LiberationSans-Regular.ttf"));
  const bold = await readFile(font("LiberationSans-Bold.ttf"));
  const italic = await readFile(font("LiberationSans-Italic.ttf"));
  const doc = new PDFDocument({
    size: "A4", margins: { top: 54, right: 55, bottom: 58, left: 55 }, bufferPages: true,
    info: {
      Title: `${snapshot.proposal.title} — Approved proposal`, Author: snapshot.organization.displayName,
      Subject: `Approved proposal version ${snapshot.proposal.versionNo}; snapshot ${approvedContentHash}`,
      Creator: "Proposal Platform; proposal-template-v1", Producer: "PDFKit 0.21.0",
      CreationDate: approvalDate, ModDate: approvalDate,
    },
  });
  doc.registerFont("Liberation", regular).registerFont("LiberationBold", bold).registerFont("LiberationItalic", italic);
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer | Uint8Array) => chunks.push(Buffer.from(chunk)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  doc.fillColor(brand).font("LiberationBold").fontSize(10).text(plainText(snapshot.organization.displayName.toUpperCase()), { characterSpacing: 0.5 });
  doc.moveDown(1.4).fontSize(26).text("Proposal", { lineGap: 3 });
  doc.moveDown(0.35).fillColor("#1b2630").fontSize(15).text(plainText(snapshot.proposal.title));
  doc.moveDown(0.8).fillColor(accent).fontSize(11).text(plainText(snapshot.client.companyName));
  doc.moveDown(0.25).fillColor("#3d4b57").font("Liberation").fontSize(10)
    .text(`Prepared for ${plainText(snapshot.client.contactName)}${snapshot.client.industry ? ` · ${plainText(snapshot.client.industry)}` : ""}`)
    .text(`Prepared by ${plainText(snapshot.salesperson.displayName)}`)
    .text(`Version ${snapshot.proposal.versionNo} · Approved ${approvalDate.toISOString().slice(0, 10)}`)
    .text(`Approved by ${plainText(approval.approvedBy)}`);
  doc.moveDown(1.1).moveTo(55, doc.y).lineTo(540, doc.y).lineWidth(1).strokeColor(accent).stroke();
  doc.moveDown(1);

  for (const key of sectionKeys) {
    const section = sections.get(key)!;
    if (key !== "investment" && !plainText(section.body)) throw new Error(`Frozen section ${key} is empty.`);
    // Keep a pricing or payment table on one page with its heading whenever it fits.
    const content = sectionView(key, section.body, snapshot.commercial);
    const tableRows = content.type === "investment" ? content.view.rows.length + content.view.adjustments.length + 2 : content.type === "terms" ? content.view.milestones.length + 2 : 0;
    ensureSpace(doc, Math.min(60 + tableRows * 26, 600));
    doc.fillColor(brand).font("LiberationBold").fontSize(16).text(labels[key], LEFT, doc.y, { width: WIDTH });
    doc.moveDown(0.25);
    drawSection(doc, key, section.body, snapshot.commercial, brand);
    doc.moveDown(0.75);
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    const page = doc.page;
    const footerY = page.height - 38;
    const originalBottomMargin = page.margins.bottom;
    const snapshotLabel = `Approved snapshot SHA-256 ${approvedContentHash}`;
    const pageLabel = `${i + 1} / ${pages.count}`;
    try {
      // Keep the footer in the reserved bottom area without allowing PDFKit's
      // text wrapper to create a new page when the footer is below body maxY.
      page.margins.bottom = 12;
      doc.strokeColor("#d8e0e5").lineWidth(0.5).moveTo(55, footerY - 8).lineTo(page.width - 55, footerY - 8).stroke();
      doc.fillColor("#667480").font("Liberation").fontSize(7);
      doc.text(snapshotLabel, 55, footerY, { lineBreak: false });
      const pageLabelWidth = doc.widthOfString(pageLabel);
      doc.text(pageLabel, page.width - 55 - pageLabelWidth, footerY, { lineBreak: false });
    } finally {
      page.margins.bottom = originalBottomMargin;
    }
  }
  doc.end();
  const output = await finished;
  if (output.byteLength < 1000 || output.byteLength > 20 * 1024 * 1024 || !output.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Rendered PDF failed its size or file-signature checks.");
  return output;
}
