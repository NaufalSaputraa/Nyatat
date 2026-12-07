function parseLocalComponents(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): Date | null {
  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }
  return date;
}

const LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Converts a stored UTC/RFC3339 timestamp (or naive local datetime) into
 * local `YYYY-MM-DDTHH:mm` format for `<input type="datetime-local">`.
 */
export function toLocalDatetimeInputValue(
  iso: string | null | undefined
): string {
  if (!iso || !iso.trim()) {
    return "";
  }
  const normalized = iso.trim().replace(" ", "T");
  const localMatch = normalized.match(LOCAL_DATETIME_RE);
  const date = localMatch
    ? parseLocalComponents(
        Number(localMatch[1]),
        Number(localMatch[2]),
        Number(localMatch[3]),
        Number(localMatch[4]),
        Number(localMatch[5]),
        localMatch[6] ? Number(localMatch[6]) : 0
      )
    : new Date(normalized);

  if (!date || Number.isNaN(date.getTime())) {
    return "";
  }

  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Converts a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm`) or ISO
 * datetime string to a UTC RFC3339 string, returning `null` for empty/invalid values.
 */
export function fromLocalDatetimeInputValue(
  raw: string | null | undefined
): string | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const normalized = raw.trim().replace(" ", "T");
  const localMatch = normalized.match(LOCAL_DATETIME_RE);
  if (localMatch) {
    const localDate = parseLocalComponents(
      Number(localMatch[1]),
      Number(localMatch[2]),
      Number(localMatch[3]),
      Number(localMatch[4]),
      Number(localMatch[5]),
      localMatch[6] ? Number(localMatch[6]) : 0
    );
    return localDate ? localDate.toISOString() : null;
  }

  if (!/^\d{4}-\d{2}-\d{2}T/.test(normalized)) {
    return null;
  }
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

export function formatReminderTime(
  iso: string | null | undefined
): string | null {
  if (!iso || !iso.trim()) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
