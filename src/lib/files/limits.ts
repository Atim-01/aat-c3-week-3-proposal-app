export const MAX_SUPPORTING_FILES = 5;
export const MAX_SUPPORTING_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACTED_TEXT_BYTES = 262144;
export const NO_READABLE_TEXT_MESSAGE = "No readable text found. Upload a text-based version.";
export const SUPPORTING_FILE_ACCEPT = ".pdf,.docx,.txt,.md,.markdown";

export const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
};

const COMPATIBLE_BROWSER_TYPES: Record<string, string[]> = {
  "application/pdf": ["application/pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  "text/plain": ["text/plain"],
  "text/markdown": ["text/markdown", "text/plain", "text/x-markdown"],
};

export function extensionOf(fileName: string) {
  return fileName.split(/[\\/]/).at(-1)?.split(".").at(-1)?.toLowerCase() ?? "";
}

export function mimeForFileName(fileName: string) {
  return MIME_BY_EXTENSION[extensionOf(fileName)] ?? null;
}

export function browserTypeAllowed(mimeType: string, browserType: string) {
  if (!browserType || browserType === "application/octet-stream") return true;
  return (COMPATIBLE_BROWSER_TYPES[mimeType] ?? [mimeType]).includes(browserType);
}

export function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "Unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function occupyingAttachmentCount(files: { state: string }[]) {
  return files.filter((file) => file.state !== "failed").length;
}

export function selectedGenerationCount(files: { state: string; include_in_generation?: boolean }[]) {
  return files.filter((file) => file.state === "ready" && file.include_in_generation !== false).length;
}

export function clientUploadIssue(file: { name: string; size: number; type: string }, currentCount: number) {
  if (currentCount >= MAX_SUPPORTING_FILES) return "This draft already has 5 supporting files. Remove a file before adding another.";
  if (file.size < 1) return "Choose a file that contains data.";
  if (file.size > MAX_SUPPORTING_FILE_BYTES) return "Each supporting file must be 10 MB or smaller.";
  const mimeType = mimeForFileName(file.name);
  if (!mimeType || !browserTypeAllowed(mimeType, file.type)) return "Only PDF, DOCX, TXT and Markdown files are accepted.";
  return null;
}
