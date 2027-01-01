import { browserTypeAllowed, MAX_SUPPORTING_FILE_BYTES, MAX_SUPPORTING_FILES, mimeForFileName } from "./limits";

export type UploadIssueKind = "empty" | "size" | "format" | "duplicate" | "limit";

export type UploadIssue = {
  kind: UploadIssueKind;
  title: string;
  message: string;
  recovery: string;
};

export const UPLOAD_ISSUE_COPY: Record<UploadIssueKind, Omit<UploadIssue, "kind">> = {
  empty: {
    title: "File is empty",
    message: "This file does not contain any data.",
    recovery: "Choose a file that contains readable content.",
  },
  size: {
    title: "File exceeds 10 MB",
    message: "Each supporting file must be 10 MB or smaller.",
    recovery: "Choose a smaller file, then upload again.",
  },
  format: {
    title: "Unsupported file format",
    message: "Only PDF, DOCX, TXT and Markdown files are accepted.",
    recovery: "Choose a PDF, DOCX, TXT or Markdown file.",
  },
  duplicate: {
    title: "Duplicate file",
    message: "This document is already attached to the current proposal version.",
    recovery: "Keep the original upload, or remove it first if you need to replace the file.",
  },
  limit: {
    title: "Maximum five attachments reached",
    message: `This draft already has ${MAX_SUPPORTING_FILES} supporting files.`,
    recovery: "Remove a file before adding another.",
  },
};

export function fileContentIssue(file: { name: string; size: number; type: string }): UploadIssue | null {
  if (file.size < 1) return { kind: "empty", ...UPLOAD_ISSUE_COPY.empty };
  if (file.size > MAX_SUPPORTING_FILE_BYTES) return { kind: "size", ...UPLOAD_ISSUE_COPY.size };
  const mimeType = mimeForFileName(file.name);
  if (!mimeType || !browserTypeAllowed(mimeType, file.type)) return { kind: "format", ...UPLOAD_ISSUE_COPY.format };
  return null;
}

export function duplicateFileIssue(): UploadIssue {
  return { kind: "duplicate", ...UPLOAD_ISSUE_COPY.duplicate };
}

export function attachmentLimitIssue(): UploadIssue {
  return { kind: "limit", ...UPLOAD_ISSUE_COPY.limit };
}

export function classifyUploadIssue(file: { name: string; size: number; type: string }, options: { duplicate?: boolean; currentCount: number }): UploadIssue | null {
  const content = fileContentIssue(file);
  if (content) return content;
  if (options.duplicate) return duplicateFileIssue();
  if (options.currentCount >= MAX_SUPPORTING_FILES) return attachmentLimitIssue();
  return null;
}

export function issueFromServerError(error: string | undefined, status: number): UploadIssue | null {
  const text = error ?? "";
  if (/10 MB/i.test(text) || /exceeds 10 MB/i.test(text)) return { kind: "size", ...UPLOAD_ISSUE_COPY.size };
  if (/unsupported file format|only PDF, DOCX, TXT and Markdown|content does not match/i.test(text) || status === 415) {
    return { kind: "format", ...UPLOAD_ISSUE_COPY.format };
  }
  if (/duplicate file/i.test(text) || (status === 409 && /duplicate/i.test(text))) return duplicateFileIssue();
  if (/maximum five attachments|already has 5 supporting files|maximum supporting file count/i.test(text)) return attachmentLimitIssue();
  return null;
}
