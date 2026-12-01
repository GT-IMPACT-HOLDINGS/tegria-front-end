/**
 * Extract markdown blockquotes and find flexible (case / whitespace) matches
 * in OSNG playfield prose for marker-style emphasis.
 *
 * Accepts:
 * - classic line-leading `>` blockquotes
 * - inline `> "…"` / `> '…'` (Hanuman often puts these mid-paragraph)
 */

function unwrapQuoteMarks(s: string): string {
  const t = String(s || "").trim();
  if (t.length < 2) return t;
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["‘", "’"],
  ];
  for (const [a, b] of pairs) {
    if (t.startsWith(a) && t.endsWith(b)) return t.slice(a.length, -b.length).trim();
  }
  return t;
}

function pushUnique(out: string[], q: string) {
  const cleaned = unwrapQuoteMarks(q);
  if (!cleaned) return;
  const key = cleaned.toLowerCase();
  if (out.some((x) => x.toLowerCase() === key)) return;
  out.push(cleaned);
}

export function extractMarkdownBlockquotes(markdown: string): string[] {
  const raw = String(markdown || "");
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let buf: string[] = [];
  const flush = () => {
    const q = buf.join("\n").trim();
    if (q) pushUnique(out, q);
    buf = [];
  };
  for (const line of lines) {
    const m = /^(?:>\s?)(.*)$/.exec(line);
    if (m) {
      buf.push(m[1]);
    } else if (buf.length) {
      flush();
    }
  }
  if (buf.length) flush();

  // Inline mid-paragraph: `…: > "garden prose"` (not a line-leading blockquote).
  const inlineRe = />\s*(?:"([^"\n]+)"|'([^'\n]+)'|“([^”\n]+)”|‘([^’\n]+)’)/g;
  let im: RegExpExecArray | null;
  while ((im = inlineRe.exec(raw)) !== null) {
    const body = im[1] || im[2] || im[3] || im[4] || "";
    pushUnique(out, body);
  }

  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive; any run of whitespace in needle matches any whitespace in haystack. */
export function findFlexibleMatches(
  haystack: string,
  needle: string
): Array<{ start: number; end: number }> {
  const trimmed = String(needle || "").trim();
  if (!trimmed || !haystack) return [];
  const parts = trimmed.split(/\s+/).map(escapeRegExp).filter(Boolean);
  if (!parts.length) return [];
  const re = new RegExp(parts.join("\\s+"), "gi");
  const hits: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(haystack)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    hits.push({ start: m.index, end: m.index + m[0].length });
  }
  return hits;
}

export function mergeRanges(
  ranges: Array<{ start: number; end: number }>
): Array<{ start: number; end: number }> {
  if (!ranges.length) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Array<{ start: number; end: number }> = [
    { ...sorted[0] },
  ];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = out[out.length - 1];
    if (cur.start <= last.end) {
      last.end = Math.max(last.end, cur.end);
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

export function rangesForQuotes(
  haystack: string,
  quotes: string[]
): Array<{ start: number; end: number }> {
  const all: Array<{ start: number; end: number }> = [];
  for (const q of quotes) {
    all.push(...findFlexibleMatches(haystack, q));
  }
  return mergeRanges(all);
}

export type QuoteTextPart = { text: string; hit: boolean };

export function splitTextByQuoteRanges(
  text: string,
  quotes: string[]
): QuoteTextPart[] {
  const raw = String(text || "");
  if (!raw || !quotes.length) return [{ text: raw, hit: false }];
  const ranges = rangesForQuotes(raw, quotes);
  if (!ranges.length) return [{ text: raw, hit: false }];
  const parts: QuoteTextPart[] = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) {
      parts.push({ text: raw.slice(cursor, r.start), hit: false });
    }
    parts.push({ text: raw.slice(r.start, r.end), hit: true });
    cursor = r.end;
  }
  if (cursor < raw.length) {
    parts.push({ text: raw.slice(cursor), hit: false });
  }
  return parts;
}

export function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Build safe HTML with marker spans for matched quote ranges. */
export function highlightedProseHtml(text: string, quotes: string[]): string {
  return splitTextByQuoteRanges(text, quotes)
    .map((p) =>
      p.hit
        ? `<mark class="osn-quote-mark">${escapeHtml(p.text)}</mark>`
        : escapeHtml(p.text)
    )
    .join("");
}
