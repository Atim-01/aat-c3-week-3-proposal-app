import "server-only";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_EXTRACTED_TEXT_BYTES, NO_READABLE_TEXT_MESSAGE } from "./limits";

function pdfjsPackageRoot() {
  return join(process.cwd(), "node_modules", "pdfjs-dist");
}

export class ExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionError";
  }
}

function zipInfo(bytes: Buffer) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ExtractionError("This DOCX file could not be read. Upload a valid DOCX document.");
  const count = bytes.readUInt16LE(eocd + 10);
  const size = bytes.readUInt32LE(eocd + 12);
  let offset = bytes.readUInt32LE(eocd + 16);
  if (count > 4000 || size > bytes.length || offset + size > eocd) throw new ExtractionError("This DOCX file exceeds the safe extraction limit.");
  let expanded = 0;
  let hasDocument = false;
  for (let n = 0; n < count; n++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw new ExtractionError("This DOCX file could not be read. Upload a valid DOCX document.");
    const unpacked = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (name.includes("..") || name.startsWith("/") || name.includes("\\")) throw new ExtractionError("This DOCX file contains an unsafe path.");
    if (name === "word/document.xml") hasDocument = true;
    expanded += unpacked;
    if (expanded > 20 * 1024 * 1024) throw new ExtractionError("This DOCX file exceeds the safe extraction limit.");
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (!hasDocument) throw new ExtractionError("This DOCX file could not be read. Upload a valid DOCX document.");
}

function normalizeExtractedText(value: string) {
  const text = value.replace(/\u0000/g, "").trim();
  if (!text) throw new ExtractionError(NO_READABLE_TEXT_MESSAGE);
  return text.slice(0, MAX_EXTRACTED_TEXT_BYTES);
}

async function extractPdfText(bytes: Buffer) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  (globalThis as typeof globalThis & { pdfjsWorker?: { WorkerMessageHandler: unknown } }).pdfjsWorker = pdfjsWorker;
  const pdfjsRoot = pdfjsPackageRoot();
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(pdfjsRoot, "legacy/build/pdf.worker.mjs")).href;
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    standardFontDataUrl: `${pathToFileURL(join(pdfjsRoot, "standard_fonts")).href}/`,
  }).promise;
  const pages: string[] = [];
  for (let pageNo = 1; pageNo <= Math.min(document.numPages, 25); pageNo++) {
    const page = await document.getPage(pageNo);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
    if (pages.join("\n").length >= MAX_EXTRACTED_TEXT_BYTES) break;
  }
  return pages.join("\n");
}

export async function extractSupportingText(bytes: Buffer, mime: string) {
  try {
    if (mime === "text/plain" || mime === "text/markdown") {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.includes("\0")) throw new ExtractionError("This text file contains binary data. Upload a plain TXT or Markdown file.");
      return normalizeExtractedText(text);
    }
    if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      zipInfo(bytes);
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer: bytes });
      if (result.messages.some((item) => item.type === "error")) throw new ExtractionError("This DOCX file could not be read. Upload a valid DOCX document.");
      return normalizeExtractedText(result.value);
    }
    if (mime === "application/pdf") return normalizeExtractedText(await extractPdfText(bytes));
    throw new ExtractionError("Only PDF, DOCX, TXT and Markdown files are accepted.");
  } catch (error) {
    if (error instanceof ExtractionError) throw error;
    throw new ExtractionError("This file could not be read. Upload a valid PDF, DOCX, TXT or Markdown document.");
  }
}

export function contentMatchesMime(bytes: Buffer, mimeType: string) {
  if (mimeType === "application/pdf") return bytes.subarray(0, 5).toString() === "%PDF-";
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  return !bytes.includes(0);
}
