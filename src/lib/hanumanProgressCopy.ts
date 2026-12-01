/**
 * Progress helpers for Hanuman labor.
 * Predefined expressive beats are silenced — only live host/CA lines are shown.
 */

/** Append a live status line; drop empties and consecutive duplicates. */
export function appendProgressLine(
  prev: string | null | undefined,
  nextLine: string,
  maxLines = 8
): string {
  const line = String(nextLine || "").trim();
  if (!line) return prev || "";
  const lines = String(prev || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines[lines.length - 1] === line) return lines.join("\n");
  return [...lines, line].slice(-maxLines).join("\n");
}

/** Pass through a raw CA / host log line, or null to skip empties. */
export function liveHanumanLog(rawLine: string): string | null {
  const line = String(rawLine || "").trim();
  return line || null;
}

/** Extract a live status string from a host status object, if any. */
export function liveHanumanStatus(st: unknown): string | null {
  if (st == null) return null;
  if (typeof st === "string") {
    const s = st.trim();
    return s || null;
  }
  if (typeof st !== "object") return null;
  const o = st as Record<string, unknown>;
  for (const key of ["message", "detail", "status_text", "text", "status"]) {
    const v = o[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

export function expressDraftReady(_rootOsnId?: string): string {
  return "Hanuman offers a draft";
}

export function expressCodebaseDraftReady(_rootOsnId?: string): string {
  return "Hanuman offers a reverse-engineered draft";
}
