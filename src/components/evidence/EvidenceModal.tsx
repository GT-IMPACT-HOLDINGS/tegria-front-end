import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronIcon,
  CloseIcon,
  ImageIcon,
  SendIcon,
  WindowIcon,
} from "../icons";
import {
  formatProposeError,
  modalChatUntilDone,
  resolveGtihAbsoluteUrl,
  type GtihActor,
} from "../../lib/gtihClient";
import {
  appendProgressLine,
  liveHanumanLog,
} from "../../lib/hanumanProgressCopy";
import {
  doeTextOf,
  nodeById,
  ownerOf,
  type OsngPack,
  type SessionSample,
} from "../../lib/packSession";
import {
  OsnLinkedProse,
  type OpenOsnFromChat,
} from "../../lib/osnTitleLinks";
import { useModalPresence } from "../../lib/useModalPresence";
import { usePlayfieldPanelBox } from "../../lib/usePlayfieldPanelBox";

type PlayfieldMode = "evidence" | "sud";

interface EvidenceModalProps {
  open: boolean;
  onClose: () => void;
  pack: OsngPack;
  samples: SessionSample[];
  initialOsnId: string;
  onFocusSample: (osnId: string) => void;
  onApproveChange: (osnId: string, approved: boolean) => void;
  /** Ownership gate: false disables the approval checkbox for that OSN. */
  canApproveOsn?: (osnId: string) => boolean;
  /** Jump to an OSN in the cockpit (e.g. to edit its output_spec). */
  onOpenOsn?: OpenOsnFromChat;
  /** Usage attribution for the lineage chat (GT3 X-GT3-Actor-* headers). */
  getActor?: () => GtihActor | null;
  /** Private checkbox stays default. Team review uses Approve and Reject. */
  teamReview?: {
    active: boolean;
    packIsRealized: boolean;
    samplesReady: boolean;
    owes: boolean;
    verdicts: Record<string, "approve" | "reject">;
    onVerdict: (osnId: string, evidenceId: string, verdict: "approve" | "reject") => void;
    catchUpMessage?: string | null;
  } | null;
  buildChoices?: Array<{ id: string; label: string }>;
  selectedBuildId?: string;
  onSelectBuild?: (id: string) => void;
  /** Past-build archive view: show files, hide Approve/Reject and the checkbox. */
  readOnly?: boolean;
  history?: Array<{
    id: string;
    result: "happy" | "half-happy";
    artifactLinks: string[];
    evidenceLinks: string[];
  }>;
}

function looksLikeImage(url: string | null, mediaType: string | null): boolean {
  if (mediaType && /^image\//i.test(mediaType)) return true;
  if (!url) return false;
  return /\.(png|jpe?g|gif|webp|bmp|svg)(\?|$)/i.test(url);
}

function looksLikeText(mediaType: string | null, url: string | null): boolean {
  if (mediaType && /^(text\/|application\/(json|xml|javascript))/i.test(mediaType)) {
    return true;
  }
  if (!url) return false;
  return /\.(txt|md|json|ya?ml|html?|css|js|ts|log)(\?|$)/i.test(url);
}

export function EvidenceModal({
  open,
  onClose,
  pack,
  samples,
  initialOsnId,
  onFocusSample,
  onApproveChange,
  canApproveOsn,
  onOpenOsn,
  getActor,
  teamReview = null,
  buildChoices,
  selectedBuildId,
  onSelectBuild,
  history,
  readOnly = false,
}: EvidenceModalProps) {
  const [index, setIndex] = useState(0);
  const [mode, setMode] = useState<PlayfieldMode>("evidence");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [chatStatus, setChatStatus] = useState<string | null>(null);
  const [chatError, setChatError] = useState(false);
  const [thread, setThread] = useState<Array<{ role: string; content: string }>>(
    []
  );
  const [textBody, setTextBody] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageScale, setStageScale] = useState(1);
  const { mounted, style: fadeStyle } = useModalPresence(open);
  const panelBox = usePlayfieldPanelBox(mounted);

  // Re-open / sample focus: sync carousel + evidence stage only.
  // Keep the modal chat thread across evidence reviews (do not clear on open).
  useEffect(() => {
    if (!open) return;
    const i = Math.max(
      0,
      samples.findIndex((s) => s.osnId === initialOsnId)
    );
    setIndex(i >= 0 ? i : 0);
    setMode("evidence");
    setChatStatus(null);
    setChatError(false);
    setTextBody(null);
  }, [open, initialOsnId, samples]);

  const sample = samples[index] || null;

  // Drive playfield only when the modal opens or the carousel sample changes —
  // not when parent re-creates onFocusSample (that was stealing scroll-spy focus).
  useEffect(() => {
    if (!open || !sample) return;
    onFocusSample(sample.osnId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally omit onFocusSample
  }, [open, sample?.osnId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || mode !== "sud") return;
    const el = stageRef.current;
    if (!el) return;
    const fit = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w <= 0 || h <= 0) return;
      setStageScale(Math.min(w / 1280, h / 720));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, mode, sample?.sudUrl]);

  const artifactUrl = resolveGtihAbsoluteUrl(sample?.artifactUrl);

  useEffect(() => {
    let cancelled = false;
    setTextBody(null);
    if (!sample || mode !== "evidence") return;
    const url = artifactUrl;
    if (!url) {
      setTextBody(sample.notes || "No artifact");
      return;
    }
    if (looksLikeImage(url, sample.mediaType)) return;
    if (!looksLikeText(sample.mediaType, url)) return;
    fetch(url, { cache: "no-store" })
      .then((r) => r.text())
      .then((t) => {
        if (!cancelled) setTextBody(t);
      })
      .catch(() => {
        if (!cancelled) setTextBody(sample.notes || "Could not load artifact.");
      });
    return () => {
      cancelled = true;
    };
  }, [sample, mode, artifactUrl]);

  const owner = sample ? ownerOf(pack, sample.osnId) : "Owner";
  const approveAllowed =
    !!sample && (canApproveOsn ? canApproveOsn(sample.osnId) : true);
  const showEvidenceChrome = mode === "evidence";

  const canPrev = index > 0;
  const canNext = index < samples.length - 1;

  const askLineage = useCallback(async () => {
    const question = chatInput.trim();
    if (!question || chatBusy || !sample) return;
    setChatBusy(true);
    setChatError(false);
    setChatStatus(null);
    const priorThread = thread;
    setThread((t) => [...t, { role: "user", content: question }]);
    setChatInput("");
    const focusNode = nodeById(pack, sample.osnId);
    try {
      const result = await modalChatUntilDone(
        {
          contract: "lineage_readonly",
          question,
          osng_envelope: pack,
          focus_osn_id: sample.osnId,
          focus_sample: {
            kind: "evidence",
            osn_id: sample.osnId,
            evidence_id: sample.evidenceId,
            evidence_kind: sample.kind,
            status: sample.approved ? "approved" : "collected",
            inspection_prompt: doeTextOf(focusNode),
            title: String(focusNode?.title || "").trim() || undefined,
            cohort_osn_ids: sample.cohortOsnIds,
          },
          focus_content: textBody || sample.notes || "",
          evidence_summary: samples.map((s, i) => ({
            serial: i + 1,
            evidence_id: s.evidenceId,
            osn_id: s.osnId,
            kind: s.kind,
            status: s.approved ? "approved" : "collected",
          })),
          thread: priorThread,
        },
        {
          actor: getActor ? getActor() : null,
          onLog: (line) => {
            const live = liveHanumanLog(line);
            if (!live) return;
            setChatStatus((prev) => appendProgressLine(prev, live));
          },
        }
      );
      const reply = String(result.reply || "").trim() || "Done.";
      setThread((t) => [...t, { role: "assistant", content: reply }]);
      // Progress lives in chatStatus; final answer only in the thread (no duplicate).
      setChatStatus(null);
      setChatError(false);
    } catch (e) {
      setChatError(true);
      setChatStatus(formatProposeError(e));
    } finally {
      setChatBusy(false);
    }
  }, [chatBusy, chatInput, getActor, pack, sample, samples, textBody, thread]);

  const openLinkedOsn = useCallback<OpenOsnFromChat>(
    (osnId, quoteSourceMarkdown) => {
      onOpenOsn?.(osnId, quoteSourceMarkdown);
    },
    [onOpenOsn]
  );

  const playfield = useMemo(() => {
    if (!sample) {
      return (
        <div className="text-text-muted text-sm">No sample found</div>
      );
    }
    if (mode === "sud") {
      if (sample.sudMediaKind === "software" && sample.sudUrl) {
        return (
          <div
            ref={stageRef}
            className="w-full h-full flex items-center justify-center overflow-hidden"
          >
            <div
              style={{
                width: 1280 * stageScale,
                height: 720 * stageScale,
                position: "relative",
              }}
            >
              <iframe
                title="Realized outcome"
                src={sample.sudUrl}
                className="border-0 bg-white absolute top-0 left-0 origin-top-left"
                style={{
                  width: 1280,
                  height: 720,
                  transform: `scale(${stageScale})`,
                }}
              />
            </div>
          </div>
        );
      }
      if (sample.sudText) {
        return (
          <pre className="w-full h-full overflow-auto p-4 text-xs text-text-secondary whitespace-pre-wrap font-mono">
            {sample.sudText}
          </pre>
        );
      }
      return (
        <div className="text-text-muted text-sm p-4">
          {sample.sudError || "No realized outcome."}
        </div>
      );
    }

    if (artifactUrl && looksLikeImage(artifactUrl, sample.mediaType)) {
      return (
        <div className="w-full h-full flex items-center justify-center p-4 overflow-auto">
          <img
            src={artifactUrl}
            alt="Evidence"
            className="max-w-full max-h-full object-contain"
          />
        </div>
      );
    }
    if (textBody != null) {
      return (
        <pre className="w-full h-full overflow-auto p-4 text-xs text-text-secondary whitespace-pre-wrap font-mono">
          {textBody}
        </pre>
      );
    }
    if (artifactUrl) {
      return (
        <iframe
          title="Evidence"
          src={artifactUrl}
          className="w-full h-full border-0 bg-white"
        />
      );
    }
    return (
      <div className="text-text-muted text-sm p-4">
        {sample.notes || "No artifact"}
      </div>
    );
  }, [mode, sample, stageScale, textBody, artifactUrl]);

  if (!mounted) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70"
      style={fadeStyle}
      role="dialog"
      aria-modal="true"
      aria-hidden={!open}
      aria-label="Evidence review"
      onMouseDown={(e) => {
        if (!open) return;
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="fixed flex flex-col rounded-xl bg-bg-primary border border-white/10 shadow-2xl overflow-hidden"
        style={
          panelBox
            ? {
                top: panelBox.top,
                left: panelBox.left,
                width: panelBox.width,
                height: panelBox.height,
              }
            : {
                top: "5vh",
                left: "5vw",
                width: "90vw",
                height: "90vh",
                maxWidth: 1600,
              }
        }
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-white/10 shrink-0">
          {buildChoices && buildChoices.length > 1 ? (
            <div className="flex items-center gap-1 shrink-0">
              {buildChoices.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => onSelectBuild?.(choice.id)}
                  className={`px-2 py-1 rounded-md text-xs ${
                    selectedBuildId === choice.id
                      ? "text-text-primary bg-bg-surface-hover"
                      : "text-text-muted hover:text-text-primary"
                  }`}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          ) : null}
          {history && history.length > 0 && selectedBuildId?.startsWith("history:") ? (
            <div className="text-text-muted text-xs truncate">
              {history
                .filter((row) => `history:${row.id}` === selectedBuildId)
                .map((row) => (
                  <span key={row.id}>
                    {row.result === "happy" ? "Happy sign-off" : "Half-happy sign-off"}
                    {row.artifactLinks.map((href) => (
                      <a
                        key={href}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="ml-2 underline"
                      >
                        Artifact
                      </a>
                    ))}
                    {row.evidenceLinks.map((href) => (
                      <a
                        key={href}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="ml-2 underline"
                      >
                        Evidence
                      </a>
                    ))}
                  </span>
                ))}
            </div>
          ) : null}
          <div className="flex items-center gap-3 min-w-0">
            {showEvidenceChrome ? (
              <>
                <span className="text-text-primary text-sm font-medium truncate">
                  {owner}
                </span>
                {readOnly ? null : teamReview?.active ? (
                  <>
                    {teamReview.catchUpMessage ? (
                      <span className="text-text-muted text-xs">
                        {teamReview.catchUpMessage}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      disabled={
                        !approveAllowed ||
                        !teamReview.owes ||
                        !teamReview.samplesReady ||
                        !teamReview.packIsRealized ||
                        Boolean(
                          sample &&
                            teamReview.verdicts[
                              `${sample.osnId}::${sample.evidenceId}`
                            ]
                        )
                      }
                      onClick={() => {
                        if (!sample) return;
                        teamReview.onVerdict(
                          sample.osnId,
                          sample.evidenceId,
                          "approve"
                        );
                      }}
                      className="px-2 py-1 rounded-md text-xs text-text-primary bg-white/10 hover:bg-white/15 disabled:opacity-40"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={
                        !approveAllowed ||
                        !teamReview.owes ||
                        !teamReview.samplesReady ||
                        !teamReview.packIsRealized ||
                        Boolean(
                          sample &&
                            teamReview.verdicts[
                              `${sample.osnId}::${sample.evidenceId}`
                            ]
                        )
                      }
                      onClick={() => {
                        if (!sample) return;
                        teamReview.onVerdict(
                          sample.osnId,
                          sample.evidenceId,
                          "reject"
                        );
                      }}
                      className="px-2 py-1 rounded-md text-xs text-text-primary bg-white/10 hover:bg-white/15 disabled:opacity-40"
                    >
                      Reject
                    </button>
                  </>
                ) : readOnly ? null : (
                <label
                  className={`flex items-center select-none ${
                    approveAllowed ? "cursor-pointer" : "cursor-not-allowed opacity-50"
                  }`}
                  title={approveAllowed ? "Approve" : "Only the owner can approve"}
                >
                  <input
                    type="checkbox"
                    checked={!!sample?.approved}
                    disabled={!approveAllowed}
                    aria-label="Approve"
                    title={approveAllowed ? "Approve" : "Only the owner can approve"}
                    onChange={(e) => {
                      if (sample && approveAllowed) {
                        onApproveChange(sample.osnId, e.target.checked);
                      }
                    }}
                  />
                </label>
                )}
              </>
            ) : (
              <span className="text-text-muted text-sm">Realized Outcome</span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              title={
                mode === "evidence"
                  ? "Show realized outcome"
                  : "Show evidence"
              }
              aria-label={
                mode === "evidence"
                  ? "Show realized outcome"
                  : "Show evidence"
              }
              onClick={() =>
                setMode((m) => (m === "evidence" ? "sud" : "evidence"))
              }
              className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover"
            >
              {mode === "evidence" ? (
                <WindowIcon size={22} />
              ) : (
                <ImageIcon size={22} />
              )}
            </button>

            {showEvidenceChrome ? (
              <>
                <button
                  type="button"
                  disabled={!canPrev}
                  onClick={() => setIndex((i) => Math.max(0, i - 1))}
                  className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover disabled:opacity-30"
                  aria-label="Previous sample"
                >
                  <ChevronIcon size={22} direction="left" />
                </button>
                <button
                  type="button"
                  disabled={!canNext}
                  onClick={() =>
                    setIndex((i) => Math.min(samples.length - 1, i + 1))
                  }
                  className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover disabled:opacity-30"
                  aria-label="Next sample"
                >
                  <ChevronIcon size={22} direction="right" />
                </button>
              </>
            ) : null}

            <button
              type="button"
              onClick={onClose}
              className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover"
              aria-label="Close"
            >
              <CloseIcon size={22} />
            </button>
          </div>
        </div>

        <div className="flex flex-1 min-h-0">
          <div className="flex-1 min-w-0 bg-[#0b0d12] flex items-center justify-center overflow-hidden">
            {playfield}
          </div>

          <div className="w-[min(360px,32vw)] shrink-0 border-l border-white/10 flex flex-col bg-bg-surface">
            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
              {thread.map((turn, i) =>
                turn.role === "assistant" && onOpenOsn ? (
                  <OsnLinkedProse
                    key={i}
                    text={turn.content}
                    pack={pack}
                    onOpenOsn={openLinkedOsn}
                    className="text-text-context text-sm whitespace-pre-wrap"
                  />
                ) : (
                  <div
                    key={i}
                    className={
                      turn.role === "user"
                        ? "text-text-primary text-sm whitespace-pre-wrap"
                        : "text-text-context text-sm whitespace-pre-wrap"
                    }
                  >
                    {turn.content}
                  </div>
                )
              )}
              {chatStatus ? (
                <pre
                  className={
                    chatError
                      ? "text-xs whitespace-pre-wrap font-mono leading-relaxed"
                      : "text-text-context text-sm whitespace-pre-wrap font-sans"
                  }
                  style={chatError ? { color: "#e88a8a" } : undefined}
                >
                  {chatStatus}
                </pre>
              ) : null}
            </div>
            <div className="p-3 border-t border-white/10">
              <div className="flex items-end gap-2 bg-bg-input rounded-xl p-2">
                <textarea
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void askLineage();
                    }
                  }}
                  disabled={chatBusy}
                  rows={3}
                  placeholder="Inquire lineage…"
                  aria-label="Inquire lineage and evidence fidelity"
                  className="flex-1 resize-none bg-transparent text-text-primary text-sm placeholder:text-text-placeholder outline-none px-2 py-1"
                />
                <button
                  type="button"
                  disabled={chatBusy || !chatInput.trim()}
                  onClick={() => void askLineage()}
                  title="Ask (read-only lineage counsel)"
                  aria-label="Ask lineage counsel"
                  className="flex items-center justify-center size-10 rounded-full bg-accent-green-solid text-bg-surface disabled:opacity-40 shrink-0"
                >
                  <SendIcon size={20} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
