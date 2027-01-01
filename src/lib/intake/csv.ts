import Papa from "papaparse";
import {
  COMMERCIAL_CSV_HEADERS,
  GOOGLE_FORM_HEADERS,
  GOOGLE_FORM_METADATA_HEADERS,
  INTAKE_FIELD_KEYS,
  INTAKE_FIELD_LABELS,
  type IntakeFieldKey,
  type IntakeRecord,
  emptyIntake,
} from "./fields";
import { majorToMinor } from "./money";
import { collectCommercialIssues, collectIntakeIssues, defaultCommercial, missingIntakeFields, type FieldIssue } from "./validate";

export type ClientMatch = { id: string; company_name: string; contact_name: string; contact_email: string };

export type ParsedCsvRow = {
  rowNumber: number;
  raw: Record<string, string>;
  intake: IntakeRecord;
  commercial: ReturnType<typeof defaultCommercial> | Record<string, unknown>;
  commercialConfirmed: boolean;
  issues: FieldIssue[];
  missing: string[];
  unknownHeaders: string[];
  ignoredMetadata: string[];
  clientMatch: ClientMatch | null;
  clientMatchKind: "company" | "email" | "none" | "ambiguous";
};

export type CsvPreview = {
  headers: string[];
  unknownHeaders: string[];
  ignoredMetadata: string[];
  rows: ParsedCsvRow[];
  parseErrors: string[];
};

const HEADER_ALIASES: Record<string, IntakeFieldKey | "metadata" | (typeof COMMERCIAL_CSV_HEADERS)[number]> = {};

function normalizeHeader(value: string): string {
  return value.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

for (const key of INTAKE_FIELD_KEYS) {
  HEADER_ALIASES[normalizeHeader(key)] = key;
  HEADER_ALIASES[normalizeHeader(INTAKE_FIELD_LABELS[key])] = key;
  HEADER_ALIASES[normalizeHeader(GOOGLE_FORM_HEADERS[key])] = key;
}
HEADER_ALIASES[normalizeHeader("Summary of Client Needs")] = "client_needs_summary";
HEADER_ALIASES[normalizeHeader("Client's Needs")] = "client_needs_summary";
HEADER_ALIASES[normalizeHeader("Recommended Services")] = "recommended_services";
for (const header of GOOGLE_FORM_METADATA_HEADERS) HEADER_ALIASES[normalizeHeader(header)] = "metadata";
for (const header of COMMERCIAL_CSV_HEADERS) HEADER_ALIASES[normalizeHeader(header)] = header;

export function csvTemplate(): string {
  const headers = [
    ...INTAKE_FIELD_KEYS.map((key) => GOOGLE_FORM_HEADERS[key]),
    "pricing_kind",
    "currency",
    "line_item_description",
    "quantity",
    "unit_price",
    "discount",
    "tax_percent",
    "range_min",
    "range_max",
  ];
  const example = [
    "Taylor Example",
    "orders@example.com",
    "Example Company",
    "2026-12-20",
    "",
    "Describe the client need in plain text.",
    "Describe the requested scope.",
    "Describe the intended outcomes.",
    "Describe recommended services.",
    "4 weeks from kickoff",
    "Pricing to be confirmed",
    "tbd",
    "USD",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
  ];
  return Papa.unparse({ fields: headers, data: [example] });
}

export function mappingInstructions(): { question: string; header: string; field: string }[] {
  return INTAKE_FIELD_KEYS.map((key) => ({
    question: GOOGLE_FORM_HEADERS[key],
    header: GOOGLE_FORM_HEADERS[key],
    field: key,
  }));
}

export function parseCsvText(text: string): { headers: string[]; records: Record<string, string>[]; errors: string[] } {
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (header) => header.replace(/^\uFEFF/, "").trim(),
  });
  const errors = parsed.errors.map((error) => error.message);
  const headers = (parsed.meta.fields ?? []).filter(Boolean);
  const records = (parsed.data ?? []).map((row) => {
    const next: Record<string, string> = {};
    for (const header of headers) next[header] = String(row[header] ?? "");
    return next;
  });
  return { headers, records, errors };
}

function asPlain(value: string | undefined): string {
  return String(value ?? "").replace(/\u0000/g, "").trim();
}

function parseDate(value: string): string {
  const text = asPlain(value);
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const google = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (google) {
    const month = google[1].padStart(2, "0");
    const day = google[2].padStart(2, "0");
    return `${google[3]}-${month}-${day}`;
  }
  return text;
}

function matchClient(intake: IntakeRecord, clients: ClientMatch[]): { match: ClientMatch | null; kind: ParsedCsvRow["clientMatchKind"] } {
  const company = intake.company_name.trim().toLowerCase();
  const email = intake.client_email.trim().toLowerCase();
  const companyMatches = company ? clients.filter((client) => client.company_name.trim().toLowerCase() === company) : [];
  if (companyMatches.length === 1) return { match: companyMatches[0], kind: "company" };
  if (companyMatches.length > 1) return { match: null, kind: "ambiguous" };
  const emailMatches = email ? clients.filter((client) => client.contact_email.trim().toLowerCase() === email) : [];
  if (emailMatches.length === 1) return { match: emailMatches[0], kind: "email" };
  if (emailMatches.length > 1) return { match: null, kind: "ambiguous" };
  return { match: null, kind: "none" };
}

function commercialFromRow(mapped: Record<string, string>, issues: FieldIssue[]): { commercial: Record<string, unknown>; confirmed: boolean } {
  const kind = asPlain(mapped.pricing_kind).toLowerCase();
  const currency = asPlain(mapped.currency).toUpperCase() || "USD";
  if (!kind && !asPlain(mapped.unit_price) && !asPlain(mapped.range_min) && !asPlain(mapped.range_max)) {
    return { commercial: defaultCommercial(currency === "" ? "USD" : currency), confirmed: false };
  }
  if (kind && !["tbd", "fixed", "range"].includes(kind)) {
    issues.push({ field: "pricing_kind", message: "Pricing kind must be tbd, fixed or range." });
    return { commercial: defaultCommercial("USD"), confirmed: false };
  }
  if (currency && !["USD", "NGN", "GBP", "EUR"].includes(currency)) {
    issues.push({ field: "currency", message: "Choose USD, NGN, GBP or EUR." });
  }
  if (!kind || kind === "tbd") {
    if (asPlain(mapped.unit_price) || asPlain(mapped.range_min) || asPlain(mapped.range_max)) {
      issues.push({ field: "commercial", message: "Commercial amounts were present without a verified fixed or range pricing kind. Pricing stays TBD until you confirm amounts in the intake." });
    }
    return { commercial: defaultCommercial(["USD", "NGN", "GBP", "EUR"].includes(currency) ? currency : "USD"), confirmed: false };
  }
  if (kind === "range") {
    const minimum = majorToMinor(mapped.range_min);
    const maximum = majorToMinor(mapped.range_max);
    if (!minimum || !maximum) issues.push({ field: "range", message: "Enter exact minimum and maximum amounts with up to two decimal places." });
    return { commercial: { kind: "range", currency, minimum_minor: minimum ?? "", maximum_minor: maximum ?? "" }, confirmed: Boolean(minimum && maximum) };
  }
  const unit = majorToMinor(mapped.unit_price);
  const quantity = Number(asPlain(mapped.quantity) || "1");
  const discount = asPlain(mapped.discount) ? majorToMinor(mapped.discount) : "0";
  const taxPercent = asPlain(mapped.tax_percent);
  let taxBps = 0;
  if (taxPercent) {
    if (!/^\d+(\.\d{1,2})?$/.test(taxPercent)) issues.push({ field: "tax_percent", message: "Enter tax as a percentage with up to two decimal places." });
    else taxBps = Math.round(Number(taxPercent) * 100);
  }
  if (!unit) issues.push({ field: "unit_price", message: "Enter an exact unit price with up to two decimal places." });
  if (!Number.isInteger(quantity) || quantity < 1) issues.push({ field: "quantity", message: "Quantity must be a whole number of at least 1." });
  if (asPlain(mapped.discount) && discount === null) issues.push({ field: "discount", message: "Enter an exact discount with up to two decimal places." });
  const description = asPlain(mapped.line_item_description) || "Verified proposal fee";
  return {
    commercial: {
      kind: "fixed",
      currency,
      items: [{ description, quantity: Number.isInteger(quantity) && quantity >= 1 ? quantity : 1, unit_price_minor: unit ?? "0" }],
      discount_minor: discount ?? "0",
      tax_bps: taxBps,
    },
    confirmed: Boolean(unit),
  };
}

export function previewCsv(text: string, clients: ClientMatch[]): CsvPreview {
  const parsed = parseCsvText(text);
  const unknownHeaders: string[] = [];
  const ignoredMetadata: string[] = [];
  for (const header of parsed.headers) {
    const alias = HEADER_ALIASES[normalizeHeader(header)];
    if (!alias) unknownHeaders.push(header);
    else if (alias === "metadata") ignoredMetadata.push(header);
  }
  const rows = parsed.records.map((raw, index) => {
    const intake = emptyIntake();
    const commercialMapped: Record<string, string> = {};
    for (const [header, value] of Object.entries(raw)) {
      const alias = HEADER_ALIASES[normalizeHeader(header)];
      if (!alias || alias === "metadata") continue;
      if ((INTAKE_FIELD_KEYS as readonly string[]).includes(alias)) {
        const key = alias as IntakeFieldKey;
        intake[key] = key === "date_of_call" ? parseDate(value) : asPlain(value);
      } else {
        commercialMapped[alias] = value;
      }
    }
    const issues = collectIntakeIssues(intake);
    if (unknownHeaders.length) issues.push({ field: "csv", message: `Unknown columns were not imported: ${unknownHeaders.join(", ")}.` });
    const commercial = commercialFromRow(commercialMapped, issues);
    issues.push(...collectCommercialIssues(commercial.commercial));
    const matched = matchClient(intake, clients);
    if (matched.kind === "ambiguous") issues.push({ field: "company_name", message: "More than one workspace client matches this response. Select the client explicitly." });
    return {
      rowNumber: index + 2,
      raw,
      intake,
      commercial: commercial.commercial,
      commercialConfirmed: commercial.confirmed,
      issues,
      missing: missingIntakeFields(intake),
      unknownHeaders,
      ignoredMetadata,
      clientMatch: matched.match,
      clientMatchKind: matched.kind,
    } satisfies ParsedCsvRow;
  });
  return { headers: parsed.headers, unknownHeaders, ignoredMetadata, rows, parseErrors: parsed.errors };
}

export function csvImportUsesAi(): false {
  return false;
}
