import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EvidenceMarkIcon, LinkIcon, MoreIcon } from "../icons";
import type { PageData } from "../../data/pages";
import {
  doePresentation,
  type SessionSample,
} from "../../lib/packSession";
import { highlightedProseHtml } from "../../lib/osnQuoteHighlight";

interface DocumentViewProps {
  pageId: string;
  pages: Record<string, PageData>;
  /** Depth-first order matching the left-panel tree (unified document). */
  pageOrder?: string[];
  scrollToAnchor?: string | null;
  samples?: Record<string, SessionSample>;
  /** Fade playfield content into bg-bg-surface (modal open/close choreography). */
  contentDimmed?: boolean;
  contentDimMs?: number;
  /**
   * Bumps to force scroll-into-view even when pageId is unchanged
   * (e.g. chat title link while that OSN is already focused).
   */
  focusEpoch?: number;
  /** Blockquote texts from the last chat OSN-title click (marker highlights). */
  quoteHighlights?: string[];
  onPageFocus?: (pageId: string) => void;
  onOutcomeEdit?: (
    osnId: string,
    field: "output_spec" | "doe",
    text: string
  ) => void;
  onOpenEvidence?: (osnId: string) => void;
  /**
   * Ownership gate: false makes an OSN's outcome text read-only.
   * Omitted = every OSN is editable (Samples, drafts).
   */
  canEditOsn?: (osnId: string) => boolean;
  /** Acquire an edit lease before a Git editing session. False cancels the edit. */
  onBeginEdit?: () => Promise<boolean>;
}

function EditableBlock({
  defaultText,
  className,
  tag: Tag = "p",
  quoteHighlights = [],
  readOnly = false,
  onCommit,
  onBeginEdit,
}: {
  pageId: string;
  blockId: string;
  defaultText: string;
  className?: string;
  tag?: "p" | "h1" | "h2" | "h3" | "li" | "span";
  quoteHighlights?: string[];
  readOnly?: boolean;
  onCommit?: (text: string) => void;
  onBeginEdit?: () => Promise<boolean>;
}) {
  const ref = useRef<HTMLElement>(null);
  const lastPaint = useRef<string | null>(null);
  const [editing, setEditing] = useState(false);

  const paintKey = `${defaultText}\0${quoteHighlights.join("\0")}\0${editing ? "1" : "0"}`;

  useEffect(() => {
    if (!ref.current) return;
    if (lastPaint.current === paintKey) return;
    lastPaint.current = paintKey;
    if (document.activeElement === ref.current || editing) {
      if (ref.current.textContent !== defaultText) {
        ref.current.textContent = defaultText;
      }
      return;
    }
    if (quoteHighlights.length) {
      ref.current.innerHTML = highlightedProseHtml(defaultText, quoteHighlights);
    } else {
      // Plain text only — never interpret OSN prose / ids as HTML.
      ref.current.textContent = defaultText;
    }
  }, [paintKey, defaultText, quoteHighlights, editing]);

  const handleFocus = useCallback(() => {
    if (readOnly) return;
    void (async () => {
      if (onBeginEdit) {
        const allowed = await onBeginEdit();
        if (!allowed) {
          ref.current?.blur();
          return;
        }
      }
      setEditing(true);
      if (ref.current) ref.current.textContent = defaultText;
    })();
  }, [defaultText, onBeginEdit, readOnly]);

  const handleBlur = useCallback(() => {
    setEditing(false);
    if (readOnly) return;
    if (!ref.current) return;
    const text = ref.current.innerText;
    onCommit?.(text);
  }, [onCommit, readOnly]);

  return (
    <Tag
      ref={ref as never}
      contentEditable={!readOnly}
      suppressContentEditableWarning
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={`outline-none rounded-sm focus:ring-1 focus:ring-border-default/30 px-1 -mx-1 ${
        readOnly ? "cursor-default" : ""
      } ${className ?? ""}`}
    />
  );
}

function OsnArticle({
  page,
  samples,
  quoteHighlights = [],
  readOnly = false,
  onOutcomeEdit,
  onOpenEvidence,
  onBeginEdit,
}: {
  page: PageData;
  samples: Record<string, SessionSample>;
  quoteHighlights?: string[];
  /** Ownership gate: outcome text of this OSN cannot be edited. */
  readOnly?: boolean;
  onOutcomeEdit?: DocumentViewProps["onOutcomeEdit"];
  onOpenEvidence?: DocumentViewProps["onOpenEvidence"];
  onBeginEdit?: DocumentViewProps["onBeginEdit"];
}) {
  const sample = samples[page.id];
  const doe = doePresentation(sample);
  // Read-only (owned by someone else): every text tone drops to muted gray.
  const strong = readOnly ? "text-text-muted" : "text-text-primary";
  const body = readOnly ? "text-text-muted" : "text-text-secondary";
  const quote = readOnly ? "text-text-muted" : "text-text-quote";

  return (
    <article
      data-osn-id={page.id}
      className="flex flex-col gap-11 scroll-mt-6"
    >
      <EditableBlock
        pageId={page.id}
        blockId="title"
        defaultText={page.title}
        tag="h1"
        className={`${strong} font-bold text-[34px] overflow-hidden`}
        quoteHighlights={quoteHighlights}
        readOnly={readOnly}
        onBeginEdit={onBeginEdit}
      />
      {readOnly && page.ownerLogin ? (
        <p className="text-text-muted text-xs -mt-8">
          Owned by {page.ownerLogin}. Read-only for you.
        </p>
      ) : null}

      {page.sections.map((section, si) => {
        const isDoe =
          section.anchorId === "doe" ||
          section.heading === "Required evidences";
        const isSpec = section.heading === "Desired outcome";

        return (
          <div
            key={si}
            className="flex flex-col gap-2.5"
            {...(section.anchorId
              ? { "data-anchor": section.anchorId }
              : {})}
          >
            <div className="flex items-center gap-2">
              <EditableBlock
                pageId={page.id}
                blockId={`s${si}-heading`}
                defaultText={section.heading}
                tag="h3"
                className={`${strong} font-semibold text-lg`}
                quoteHighlights={quoteHighlights}
                readOnly={readOnly}
                onBeginEdit={onBeginEdit}
              />
              {isDoe ? (
                <button
                  type="button"
                  disabled={!doe.clickable}
                  title={
                    doe.mark === "none"
                      ? "No sample collected"
                      : doe.stale
                        ? "Earlier revision"
                        : doe.mark === "approved"
                          ? "Approved sample"
                          : "Collected sample"
                  }
                  aria-label="Open evidence sample"
                  onClick={() => {
                    if (doe.clickable) onOpenEvidence?.(page.id);
                  }}
                  className={`flex items-center justify-center size-7 rounded-md ${
                    doe.clickable
                      ? "text-text-primary hover:bg-bg-surface-hover cursor-pointer"
                      : "cursor-default"
                  }`}
                >
                  <EvidenceMarkIcon
                    mark={doe.mark}
                    stale={doe.stale || doe.mark === "none"}
                    size={16}
                  />
                </button>
              ) : null}
            </div>

            {section.blocks.map((block, bi) => {
              const blockId = `s${si}-b${bi}`;

              if (block.type === "paragraph") {
                return (
                  <EditableBlock
                    key={bi}
                    pageId={page.id}
                    blockId={blockId}
                    defaultText={block.text}
                    className={`${body} text-[14.5px] leading-relaxed`}
                    quoteHighlights={quoteHighlights}
                    readOnly={readOnly}
                    onBeginEdit={onBeginEdit}
                    onCommit={
                      isSpec
                        ? (text) =>
                            onOutcomeEdit?.(page.id, "output_spec", text)
                        : isDoe
                          ? (text) => onOutcomeEdit?.(page.id, "doe", text)
                          : undefined
                    }
                  />
                );
              }

              if (block.type === "list") {
                return (
                  <EditableBlock
                    key={bi}
                    pageId={page.id}
                    blockId={blockId}
                    defaultText={block.text}
                    tag="li"
                    className={`${body} text-[14.5px] leading-relaxed list-disc ml-5`}
                    quoteHighlights={quoteHighlights}
                    readOnly={readOnly}
                    onBeginEdit={onBeginEdit}
                    onCommit={
                      isDoe && bi === 0
                        ? (text) => onOutcomeEdit?.(page.id, "doe", text)
                        : undefined
                    }
                  />
                );
              }

              if (block.type === "labeled") {
                return (
                  <div
                    key={bi}
                    contentEditable={!readOnly}
                    suppressContentEditableWarning
                    className={`${body} text-[14.5px] leading-relaxed outline-none rounded-sm focus:ring-1 focus:ring-border-default/30 px-1 -mx-1`}
                    onFocus={(e) => {
                      if (readOnly || !onBeginEdit) return;
                      void onBeginEdit().then((allowed) => {
                        if (!allowed) e.currentTarget.blur();
                      });
                    }}
                    dangerouslySetInnerHTML={{
                      __html: `<strong class="${strong} font-semibold">${block.label}</strong> ${block.text}`,
                    }}
                  />
                );
              }

              if (block.type === "quote") {
                return (
                  <EditableBlock
                    key={bi}
                    pageId={page.id}
                    blockId={blockId}
                    defaultText={block.text}
                    className={`${quote} text-[14.5px] leading-relaxed italic`}
                    quoteHighlights={quoteHighlights}
                    readOnly={readOnly}
                    onBeginEdit={onBeginEdit}
                  />
                );
              }

              return null;
            })}
          </div>
        );
      })}
    </article>
  );
}

export function DocumentView({
  pageId,
  pages,
  pageOrder,
  scrollToAnchor,
  samples = {},
  contentDimmed = false,
  contentDimMs = 2000,
  focusEpoch = 0,
  quoteHighlights = [],
  onPageFocus,
  onOutcomeEdit,
  onOpenEvidence,
  canEditOsn,
  onBeginEdit,
}: DocumentViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const ignoreSpyUntilRef = useRef(0);
  const focusFromSpyRef = useRef<string | null>(null);
  const prevFocusEpochRef = useRef(focusEpoch);
  /** After programmatic scroll-into-view, ignore spy until this timestamp. */
  const pinSpyUntilRef = useRef(0);
  const page = pages[pageId];
  const contentFadeStyle = {
    opacity: contentDimmed ? 0 : 1,
    transition: `opacity ${contentDimMs}ms ease`,
    pointerEvents: contentDimmed ? ("none" as const) : undefined,
  };

  const orderedIds = useMemo(() => {
    if (pageOrder && pageOrder.length) {
      return pageOrder.filter((id) => pages[id]);
    }
    if (pageId && pages[pageId]) return [pageId];
    return Object.keys(pages);
  }, [pageOrder, pages, pageId]);

  const suppressSpy = useCallback((ms = 900) => {
    ignoreSpyUntilRef.current = Date.now() + ms;
  }, []);

  const scrollToFocused = useCallback(
    (id: string, anchor?: string | null) => {
      const root = scrollRef.current;
      if (!root) return;
      const article = root.querySelector(
        `[data-osn-id="${CSS.escape(id)}"]`
      ) as HTMLElement | null;
      if (!article) return;
      const target = anchor
        ? ((article.querySelector(
            `[data-anchor="${CSS.escape(anchor)}"]`
          ) as HTMLElement | null) ?? article)
        : article;
      // scrollIntoView is a no-op when a tall article already intersects the
      // viewport (e.g. chat link to Bootstrap while scrolled through its body).
      // Scroll the playfield root explicitly so mid-article jumps still go to top.
      const rootRect = root.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const scrollMargin = 24; // matches scroll-mt-6
      const nextTop = Math.max(
        0,
        root.scrollTop + (targetRect.top - rootRect.top) - scrollMargin
      );
      suppressSpy(1200);
      // Keep spy off briefly after nav so atBottom cannot steal a mid-tree target.
      pinSpyUntilRef.current = Date.now() + 1800;
      root.scrollTo({ top: nextTop, behavior: "smooth" });
    },
    [suppressSpy]
  );

  useEffect(() => {
    if (!pageId || !pages[pageId]) return;
    const epochBump = focusEpoch !== prevFocusEpochRef.current;
    prevFocusEpochRef.current = focusEpoch;
    if (focusFromSpyRef.current === pageId && !epochBump) {
      focusFromSpyRef.current = null;
      return;
    }
    focusFromSpyRef.current = null;
    scrollToFocused(pageId, scrollToAnchor);
  }, [pageId, scrollToAnchor, pages, scrollToFocused, focusEpoch]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || orderedIds.length <= 1 || !onPageFocus) return;

    const updateFocus = () => {
      const now = Date.now();
      if (now < ignoreSpyUntilRef.current) return;
      if (now < pinSpyUntilRef.current) return;
      const probe = root.scrollTop + Math.min(140, root.clientHeight * 0.22);
      const atBottom =
        root.scrollTop + root.clientHeight >= root.scrollHeight - 24;
      let next = orderedIds[0];
      // At document end the last heading often never reaches the probe — focus it.
      if (atBottom) {
        next = orderedIds[orderedIds.length - 1];
      } else {
        for (const id of orderedIds) {
          const el = root.querySelector(
            `[data-osn-id="${CSS.escape(id)}"]`
          ) as HTMLElement | null;
          if (!el) continue;
          if (el.offsetTop <= probe) next = id;
          else break;
        }
      }
      if (next && next !== pageId) {
        focusFromSpyRef.current = next;
        onPageFocus(next);
      }
    };

    // User scroll intent cancels the post-nav pin so end-of-doc can focus the last OSN.
    const clearPinFromUser = () => {
      if (pinSpyUntilRef.current === 0) return;
      pinSpyUntilRef.current = 0;
      ignoreSpyUntilRef.current = 0;
    };

    root.addEventListener("scroll", updateFocus, { passive: true });
    root.addEventListener("wheel", clearPinFromUser, { passive: true });
    root.addEventListener("touchmove", clearPinFromUser, { passive: true });
    updateFocus();
    return () => {
      root.removeEventListener("scroll", updateFocus);
      root.removeEventListener("wheel", clearPinFromUser);
      root.removeEventListener("touchmove", clearPinFromUser);
    };
  }, [orderedIds, onPageFocus, pageId]);

  if (!page && orderedIds.length === 0) {
    return (
      <div
        data-tegria-playfield
        className="bg-bg-surface rounded-2xl flex flex-col h-full overflow-hidden items-center justify-center"
      >
        <span
          className="text-text-white font-medium text-[10.4rem] leading-none opacity-[0.07]"
          style={{
            fontFamily: "Papyrus, fantasy, serif",
            ...contentFadeStyle,
            opacity: contentDimmed ? 0 : 0.07,
          }}
        >
          Tegria
        </span>
      </div>
    );
  }

  const headerPage = pages[pageId] || pages[orderedIds[0]];
  const crumb = headerPage?.breadcrumb || [];
  const headerReadOnly =
    !!headerPage && !!canEditOsn && !canEditOsn(headerPage.id);

  return (
    <div
      data-tegria-playfield
      className="bg-bg-surface rounded-2xl flex flex-col h-full overflow-hidden"
    >
      <div
        className="flex flex-col h-full min-h-0"
        style={contentFadeStyle}
        aria-hidden={contentDimmed}
      >
        <div className="flex items-center justify-between p-4 h-[76px] shrink-0">
          <div className="flex items-center gap-2 text-base font-medium overflow-hidden">
            {crumb.map((c, i) => (
              <span key={i} className="flex items-center gap-2">
                {i > 0 && <span className="text-text-breadcrumb">/</span>}
                <span
                  className={
                    i === crumb.length - 1
                      ? headerReadOnly
                        ? "text-text-muted"
                        : "text-text-white"
                      : "text-text-breadcrumb"
                  }
                >
                  {c}
                </span>
                {i === crumb.length - 1 && headerPage?.ownerLogin ? (
                  <span
                    className="text-text-muted text-xs font-normal"
                    title={`Owned by ${headerPage.ownerLogin}`}
                  >
                    {headerPage.ownerLogin}
                  </span>
                ) : null}
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="flex items-center justify-center size-10 text-text-muted hover:text-text-primary"
            >
              <LinkIcon size={24} />
            </button>
            <button
              type="button"
              className="flex items-center justify-center size-10 text-text-muted hover:text-text-primary"
            >
              <MoreIcon size={24} />
            </button>
          </div>
        </div>

        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto px-10 xl:px-[100px] 2xl:px-[156px] pt-[100px] pb-[45vh]"
        >
          <div className="max-w-[740px] flex flex-col gap-24">
            {orderedIds.map((id, index) => {
              const p = pages[id];
              if (!p) return null;
              return (
                <div key={id} className="flex flex-col gap-24">
                  {index > 0 ? (
                    <div
                      className="h-px w-full bg-white/[0.06] -mb-12"
                      aria-hidden
                    />
                  ) : null}
                  <OsnArticle
                    page={p}
                    samples={samples}
                    quoteHighlights={quoteHighlights}
                    readOnly={canEditOsn ? !canEditOsn(p.id) : false}
                    onOutcomeEdit={onOutcomeEdit}
                    onOpenEvidence={onOpenEvidence}
                    onBeginEdit={onBeginEdit}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
