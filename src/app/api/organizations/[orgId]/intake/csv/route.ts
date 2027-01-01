import { privateJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { csvTemplate, mappingInstructions, previewCsv } from "@/lib/intake/csv";

const MAX_BYTES = 1_000_000;
const MAX_ROWS = 50;

export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  return new Response(csvTemplate(), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="proposal-intake-template.csv"',
      "cache-control": "private, no-store",
    },
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let form: FormData;
  try { form = await request.formData(); } catch { return privateJson({ error: "The CSV upload could not be read." }, 400); }
  const file = form.get("file");
  if (!(file instanceof File) || file.size < 1 || file.size > MAX_BYTES) return privateJson({ error: "Choose one CSV file smaller than 1 MB." }, 400);
  const name = file.name.toLowerCase();
  if (!name.endsWith(".csv") && file.type && !["text/csv", "application/vnd.ms-excel", "text/plain"].includes(file.type)) {
    return privateJson({ error: "Upload a CSV file exported from Google Sheets." }, 415);
  }
  const text = await file.text();
  if (text.includes("\0")) return privateJson({ error: "The uploaded file is not readable CSV text." }, 415);
  const { data: clients, error } = await context.supabase.from("clients").select("id,company_name,contact_name,contact_email").eq("org_id", orgId).is("archived_at", null).order("company_name");
  if (error) return privateJson({ error: "Workspace clients could not be loaded for matching." }, 500);
  const preview = previewCsv(text, clients ?? []);
  if (preview.rows.length > MAX_ROWS) return privateJson({ error: "This CSV has more than 50 responses. Split the file and import one batch at a time." }, 400);
  return privateJson({
    preview,
    mapping: mappingInstructions(),
    provider: "none",
    generated: false,
    submitted: false,
  });
}
