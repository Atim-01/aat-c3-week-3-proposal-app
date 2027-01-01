import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256Hex } from "./hash";

export const SUPPORTING_FILE_LIST_COLUMNS = "id,original_name,mime_type,byte_size,state,extraction_error,include_in_generation,created_at,object_path,sha256";

export type SupportingFileRecord = {
  id: string;
  original_name: string;
  mime_type: string;
  byte_size: number;
  state: string;
  extraction_error: string | null;
  include_in_generation: boolean;
  created_at: string;
  object_path: string;
  sha256?: string | null;
};

export type SupportingFileView = Omit<SupportingFileRecord, "object_path" | "sha256"> & {
  sha256: string | null;
  downloadable: boolean;
  retryable: boolean;
};

export async function withStorageFlags(supabase: SupabaseClient, files: SupportingFileRecord[]): Promise<SupportingFileView[]> {
  const views: SupportingFileView[] = [];
  for (const file of files) {
    const folder = file.object_path.split("/").slice(0, -1).join("/");
    const objectName = file.object_path.split("/").at(-1) ?? "";
    const listed = folder ? await supabase.storage.from("proposal-evidence").list(folder, { limit: 100 }) : { data: null };
    const exists = Boolean(listed.data?.some((item) => item.name === objectName));
    const { object_path: _objectPath, sha256, ...rest } = file;
    views.push({
      ...rest,
      sha256: sha256Hex(sha256),
      include_in_generation: file.state === "ready" && file.include_in_generation,
      downloadable: file.state === "ready" && exists,
      retryable: file.state === "failed",
    });
  }
  return views;
}
