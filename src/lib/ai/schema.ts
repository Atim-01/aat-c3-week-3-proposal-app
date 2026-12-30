import { z } from "zod";

export const SECTION_KEYS = ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"] as const;
export const NARRATIVE_KEYS = ["executive_summary", "objectives", "solution", "scope", "deliverables", "assumptions", "next_steps"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export type NarrativeSectionKey = (typeof NARRATIVE_KEYS)[number];

export const SectionSchema = z.object({
  key: z.enum(SECTION_KEYS),
  body: z.string().max(8000),
  sourceRefs: z.array(z.string().min(1).max(120)).max(20),
}).strict();

export const GapSchema = z.object({
  field: z.string().min(1).max(80),
  kind: z.enum(["missing", "conflict", "unsupported"]),
  severity: z.enum(["blocking", "needs_confirmation", "informational"]),
  message: z.string().min(1).max(500),
  sourceRefs: z.array(z.string().max(120)).max(20),
}).strict();

export const ProposalDocumentSchema = z.object({
  schemaVersion: z.literal("proposal-v1"),
  sections: z.array(SectionSchema).max(SECTION_KEYS.length),
}).strict();

export const ProviderOutputSchema = z.object({
  schemaVersion: z.literal("proposal-v1"),
  sections: z.array(SectionSchema).max(NARRATIVE_KEYS.length),
  gaps: z.array(GapSchema).max(40),
  warnings: z.array(z.string().min(1).max(500)).max(40),
}).strict();

export const GenerationContextSchema = z.object({
  organization: z.object({ name: z.string(), currency_default: z.string().nullable().optional() }).passthrough(),
  template: z.object({ name: z.string(), schema_version: z.string(), section_keys: z.array(z.string()) }).passthrough(),
  client: z.object({ company_name: z.string(), contact_name: z.string(), industry: z.string() }).passthrough(),
  proposal: z.object({ title: z.string(), owner_epoch: z.number(), version_id: z.string(), revision: z.number() }).passthrough(),
  intake: z.record(z.string(), z.unknown()),
  commercial: z.record(z.string(), z.unknown()),
  document: ProposalDocumentSchema,
  evidence: z.array(z.object({ source_id: z.string(), name: z.string(), text: z.string() }).passthrough()),
}).passthrough();

export type GenerationContext = z.infer<typeof GenerationContextSchema>;
export type ProposalDocument = z.infer<typeof ProposalDocumentSchema>;
export type GenerationGap = z.infer<typeof GapSchema>;

export const GenerationRequestSchema = z.object({
  versionId: z.string().uuid(),
  instanceId: z.string().uuid(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(),
  ownerEpoch: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(),
  requestKey: z.string().uuid(),
  kind: z.enum(["generate_full", "regenerate_section"]),
  sectionKey: z.enum(NARRATIVE_KEYS).optional(),
  editorialInstruction: z.string().trim().max(2000).default(""),
}).strict().superRefine((value, ctx) => {
  if (value.kind === "generate_full" && value.sectionKey) ctx.addIssue({ code: "custom", message: "Full generation cannot select a section." });
  if (value.kind === "regenerate_section" && !value.sectionKey) ctx.addIssue({ code: "custom", message: "Select a narrative section to regenerate." });
});
