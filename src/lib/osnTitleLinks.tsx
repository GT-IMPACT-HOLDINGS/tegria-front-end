import { Fragment, type ReactNode, useMemo } from "react";
import type { OsngPack } from "./packSession";

export type OsnTitleHit = { osnId: string; title: string };

/** Titles from the pack, longest first (prefer specific matches). */
export function osnTitlesFromPack(pack: OsngPack | null | undefined): OsnTitleHit[] {
  if (!pack?.nodes?.length) return [];
  const hits: OsnTitleHit[] = [];
  const seen = new Set<string>();
  for (const node of pack.nodes) {
    const osnId = String(node.id || "").trim();
    const title = String(node.title || "").trim();
    if (!osnId || !title || title.length < 2) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ osnId, title });
  }
  hits.sort((a, b) => b.title.length - a.title.length);
  return hits;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Open an OSN from a chat title link; optional markdown of the message for quote highlights. */
export type OpenOsnFromChat = (
  osnId: string,
  quoteSourceMarkdown?: string
) => void;

/**
 * Split plain text into React nodes, wrapping pack OSN titles as clickable links.
 */
export function linkifyOsnTitles(
  text: string,
  titles: OsnTitleHit[],
  onOpenOsn: OpenOsnFromChat,
  quoteSourceMarkdown?: string
): ReactNode {
  const raw = String(text || "");
  if (!raw || !titles.length) return raw;

  const pattern = titles.map((t) => escapeRegExp(t.title)).join("|");
  if (!pattern) return raw;
  const re = new RegExp(`(${pattern})`, "gi");
  const byLower = new Map(titles.map((t) => [t.title.toLowerCase(), t]));
  const source = quoteSourceMarkdown ?? raw;

  const parts = raw.split(re);
  return parts.map((part, i) => {
    const hit = byLower.get(part.toLowerCase());
    if (!hit) {
      return <Fragment key={i}>{part}</Fragment>;
    }
    return (
      <button
        key={i}
        type="button"
        onClick={() => onOpenOsn(hit.osnId, source)}
        title={`Open ${hit.title}`}
        className="underline underline-offset-2 hover:text-text-primary font-medium cursor-pointer bg-transparent border-0 p-0 inline align-baseline"
        style={{ color: "var(--color-accent-green-solid)" }}
      >
        {part}
      </button>
    );
  });
}

/** Memo-friendly wrapper for linked assistant / status prose. */
export function OsnLinkedProse({
  text,
  pack,
  onOpenOsn,
  className,
  as: Tag = "div",
}: {
  text: string;
  pack: OsngPack | null | undefined;
  onOpenOsn: OpenOsnFromChat;
  className?: string;
  as?: "div" | "span" | "pre" | "p";
}) {
  const titles = useMemo(() => osnTitlesFromPack(pack), [pack]);
  const body = useMemo(
    () => linkifyOsnTitles(text, titles, onOpenOsn, text),
    [text, titles, onOpenOsn]
  );
  return <Tag className={className}>{body}</Tag>;
}
