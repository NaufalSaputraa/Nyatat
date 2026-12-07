const DONE_STATUS_VALUES = new Set(["done", "completed", "selesai"]);

/**
 * Matches Spec 7.2 / `nyatat-core::db::is_status_done` completion aliases.
 */
export function isTaskStatusDone(status: string | null | undefined): boolean {
  if (!status) {
    return false;
  }
  return DONE_STATUS_VALUES.has(status.trim().toLowerCase());
}
