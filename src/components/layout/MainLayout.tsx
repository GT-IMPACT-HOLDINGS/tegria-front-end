import { useCallback, useEffect, useMemo, useState } from "react";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import {
  ReverseEngineerModal,
  type ReverseEngineerSubmit,
} from "./ReverseEngineerModal";
import { ChatPanel } from "../chat/ChatPanel";
import { DocumentView } from "../document/DocumentView";
import { GardenBoardModal } from "../garden/GardenBoardModal";
import { EvidenceModal } from "../evidence/EvidenceModal";
import type { GardenOpenSelection } from "../garden/GardenTopBoard";
import {
  MODAL_FADE_MS,
  PLAYFIELD_DIM_MS,
} from "../../lib/useModalPresence";
import {
  mapOsngEnvelopeToTegria,
  type PageData,
  type TreeItem,
} from "../../data/pages";
import {
  fetchBudText,
  formatProposeError,
  formatRealizeError,
  listRunEvidence,
  modalChatUntilDone,
  packFromEnvelope,
  proposeFromCodebaseUntilDone,
  proposeFromIntentUntilDone,
  realizeUntilDone,
  resolveGtihAbsoluteUrl,
  subgraphIds,
} from "../../lib/gtihClient";
import { getGarden, getVolume } from "../../lib/osngStoreClient";
import { registerSessionDraftPack } from "../../lib/sessionGardenDrafts";
import {
  applySessionToVolumeEnvelope,
  envelopeFromSessionPool,
  mergeSessionIntoGarden,
} from "../../lib/sessionGraphEdits";
import {
  appendProgressLine,
  expressCodebaseDraftReady,
  expressDraftReady,
  liveHanumanLog,
  liveHanumanStatus,
} from "../../lib/hanumanProgressCopy";
import {
  currentSamplesInOrder,
  DEFAULT_EPHEMERAL_PROPOSE_MEDIUM,
  ensurePackRealizeProfile,
  markInvolvedEarlier,
  nativeMemberIds,
  packNodeIds,
  replaceRunSamples,
  samplesFromRun,
  volumePresentation,
  withOutcomeText,
  type OsngPack,
  type SessionSample,
} from "../../lib/packSession";
import { extractMarkdownBlockquotes } from "../../lib/osnQuoteHighlight";
import type { OpenOsnFromChat } from "../../lib/osnTitleLinks";

const CHAT_TITLE_NEW_VOLUME = "agentive delegation";
const CHAT_TITLE_EDIT = "Ask for a change to this system pack…";

export function MainLayout() {
  const [chatOpen, setChatOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [activePageId, setActivePageId] = useState("");
  /** Forces playfield scroll when navigating to an already-focused OSN. */
  const [focusEpoch, setFocusEpoch] = useState(0);
  /** Active OSNG quote markers from the last chat title-link click. */
  const [quoteHighlights, setQuoteHighlights] = useState<string[]>([]);
  const [scrollAnchor, setScrollAnchor] = useState<string | null>(null);
  const [pages, setPages] = useState<Record<string, PageData>>({});
  const [treeData, setTreeData] = useState<TreeItem[]>([]);
  const [pack, setPack] = useState<OsngPack | null>(null);
  const [treeStatus, setTreeStatus] = useState<"draft" | "ready">("draft");
  const [busy, setBusy] = useState(false);
  /** True only while Realize (play) is in flight — not propose/edit. */
  const [realizing, setRealizing] = useState(false);
  /** Volume root locked for gallery pulse while Realize runs. */
  const [realizeVolumeRootId, setRealizeVolumeRootId] = useState<string | null>(
    null
  );
  const [statusText, setStatusText] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);
  const [chatTitle, setChatTitle] = useState("");
  const [samples, setSamples] = useState<Record<string, SessionSample>>({});
  const [priorRunId, setPriorRunId] = useState<string | null>(null);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceFocusOsnId, setEvidenceFocusOsnId] = useState<string | null>(
    null
  );
  /** Playfield content faded into surface bg while a modal is upcoming/open. */
  const [playfieldDimmed, setPlayfieldDimmed] = useState(false);
  /** True while waiting out the pre-modal dim before setting a modal open. */
  const [modalPending, setModalPending] = useState(false);
  const [reverseEngineerOpen, setReverseEngineerOpen] = useState(false);

  const adoptPack = useCallback(
    (
      nextPack: OsngPack,
      opts?: { status?: "draft" | "ready"; markEarlier?: boolean }
    ) => {
      const status = opts?.status ?? treeStatus;
      const priorTitles: Record<string, string> = {};
      for (const [id, page] of Object.entries(pages)) {
        if (page?.title) priorTitles[id] = page.title;
      }
      for (const node of nextPack.nodes || []) {
        const id = String(node.id || "").trim();
        const t = typeof node.title === "string" ? node.title.trim() : "";
        if (id && t) priorTitles[id] = t;
      }
      const mapped = mapOsngEnvelopeToTegria(nextPack, { status, priorTitles });
      // Keep display titles on pack nodes so later edit_osng round-trips carry them.
      const nodesWithTitles = nextPack.nodes.map((node) => {
        const id = String(node.id || "").trim();
        const pageTitle = id && mapped.pages[id]?.title;
        if (!pageTitle) return node;
        if (typeof node.title === "string" && node.title.trim()) return node;
        return { ...node, title: pageTitle };
      });
      let packWithTitles = { ...nextPack, nodes: nodesWithTitles };
      // Draft proposes: stamp software profile early so Realize cannot stay on document.
      if (status === "draft") {
        packWithTitles = ensurePackRealizeProfile(packWithTitles);
      }
      setPack(packWithTitles);
      setPages(mapped.pages);
      setTreeData(mapped.tree);
      setTreeStatus(status);
      // Session gallery overlay: propose/edit drafts appear until refresh.
      if (status === "draft") {
        registerSessionDraftPack(packWithTitles);
      }
      if (opts?.markEarlier) {
        setSamples((prev) =>
          markInvolvedEarlier(prev, packNodeIds(nextPack))
        );
      }
      return mapped;
    },
    [pages, treeStatus]
  );

  const handleAnchorClick = useCallback((pageId: string, anchorId: string) => {
    setActivePageId(pageId);
    setScrollAnchor(anchorId);
    setTimeout(() => setScrollAnchor(null), 100);
  }, []);

  const handleCreateVolume = useCallback(() => {
    setChatTitle(CHAT_TITLE_NEW_VOLUME);
    setChatOpen(true);
    setStatusText(null);
    setStatusIsError(false);
    setPages({});
    setTreeData([]);
    setActivePageId("");
    setPack(null);
    setTreeStatus("draft");
    setPriorRunId(null);
  }, []);

  const openModalAfterPlayfieldDim = useCallback(
    async (open: () => void) => {
      if (libraryOpen || evidenceOpen || modalPending) return;
      setModalPending(true);
      setPlayfieldDimmed(true);
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, PLAYFIELD_DIM_MS);
      });
      open();
      setModalPending(false);
    },
    [libraryOpen, evidenceOpen, modalPending]
  );

  const handleOpenLibrary = useCallback(() => {
    void openModalAfterPlayfieldDim(() => setLibraryOpen(true));
  }, [openModalAfterPlayfieldDim]);

  useEffect(() => {
    if (libraryOpen || evidenceOpen || modalPending) return;
    if (!playfieldDimmed) return;
    const t = window.setTimeout(
      () => setPlayfieldDimmed(false),
      MODAL_FADE_MS
    );
    return () => clearTimeout(t);
  }, [libraryOpen, evidenceOpen, modalPending, playfieldDimmed]);

  const handleOpenVolumeFromLibrary = useCallback(
    async (selection: GardenOpenSelection) => {
      // Store garden + session drafts; session graph may attach across both.
      const garden = await getGarden();
      const merged = mergeSessionIntoGarden(garden);
      let envelope;
      try {
        envelope = await getVolume(selection.volumeRootId);
      } catch (storeErr) {
        envelope = envelopeFromSessionPool(
          selection.volumeRootId,
          merged.nodes
        );
        if (!envelope) throw storeErr;
      }
      const withSession = applySessionToVolumeEnvelope(
        envelope,
        merged.nodes
      );
      const next = packFromEnvelope(withSession);
      if (!next) throw new Error("Volume envelope was empty");
      const mapped = adoptPack(next, { status: "ready" });
      const focus =
        selection.focusOsnId && mapped.pages[selection.focusOsnId]
          ? selection.focusOsnId
          : mapped.rootId || "";
      setActivePageId(focus);
      setLibraryOpen(false);
      setStatusText(null);
      setStatusIsError(false);
      setChatTitle(CHAT_TITLE_EDIT);
      setPriorRunId(null);
    },
    [adoptPack]
  );

  const handleOutcomeEdit = useCallback(
    (osnId: string, field: "output_spec" | "doe", text: string) => {
      setPack((prev) => {
        if (!prev) return prev;
        const next = withOutcomeText(prev, osnId, field, text);
        if (next === prev) return prev;
        const mapped = mapOsngEnvelopeToTegria(next, { status: treeStatus });
        setPages(mapped.pages);
        setTreeData(mapped.tree);
        setSamples((s) => markInvolvedEarlier(s, packNodeIds(next)));
        if (treeStatus === "draft") registerSessionDraftPack(next);
        return next;
      });
    },
    [treeStatus]
  );

  const handleProposeOrEdit = useCallback(
    async (intent: string) => {
      setBusy(true);
      setStatusIsError(false);
      setChatOpen(true);

      if (!pack) {
        setStatusText(null);
        try {
          const envelope = await proposeFromIntentUntilDone(
            {
              intent,
              max_descendants: 0,
              medium: DEFAULT_EPHEMERAL_PROPOSE_MEDIUM,
            },
            {
              onLog: (line) => {
                const live = liveHanumanLog(line);
                if (!live) return;
                setStatusText((prev) => appendProgressLine(prev, live));
              },
              onStatus: (st) => {
                const live = liveHanumanStatus(st);
                if (!live) return;
                setStatusText((prev) => appendProgressLine(prev, live));
              },
            }
          );
          const next = packFromEnvelope(envelope);
          if (!next) throw new Error("Propose returned an empty envelope");
          const mapped = adoptPack(next, { status: "draft" });
          if (mapped.rootId) setActivePageId(mapped.rootId);
          setChatTitle(CHAT_TITLE_EDIT);
          setStatusIsError(false);
          setStatusText(expressDraftReady());
          setPriorRunId(null);
        } catch (e) {
          setStatusIsError(true);
          setStatusText(formatProposeError(e));
        } finally {
          setBusy(false);
        }
        return;
      }

      setStatusText(null);
      try {
        const result = await modalChatUntilDone(
          {
            contract: "edit_osng",
            question: intent,
            osng_envelope: pack,
            focus_osn_id: activePageId || pack.root_osn_id,
            focus_sample: {
              kind: "osn",
              osn_id: activePageId || pack.root_osn_id,
            },
            thread: [],
          },
          {
            onLog: (line) => {
              const live = liveHanumanLog(line);
              if (!live) return;
              setStatusText((prev) => appendProgressLine(prev, live));
            },
          }
        );
        const revised = packFromEnvelope(result.envelope);
        if (revised) {
          const mapped = adoptPack(revised, {
            status: treeStatus,
            markEarlier: true,
          });
          if (activePageId && mapped.pages[activePageId]) {
            /* keep focus */
          } else if (mapped.rootId) {
            setActivePageId(mapped.rootId);
          }
        }
        setStatusIsError(false);
        setStatusText(
          String(result.reply || "").trim() || "System pack updated."
        );
      } catch (e) {
        setStatusIsError(true);
        setStatusText(formatProposeError(e));
      } finally {
        setBusy(false);
      }
    },
    [activePageId, adoptPack, pack, treeStatus]
  );

  const handleReverseEngineer = useCallback(
    async ({ file, owners }: ReverseEngineerSubmit) => {
      if (!file || busy || realizing) return;
      setReverseEngineerOpen(false);
      setBusy(true);
      setChatOpen(true);
      setStatusIsError(false);
      setStatusText(null);
      setQuoteHighlights([]);
      setChatTitle(CHAT_TITLE_EDIT);
      try {
        const envelope = await proposeFromCodebaseUntilDone(
          {
            zip: file,
            zip_filename: file.name || "upload.zip",
            medium: DEFAULT_EPHEMERAL_PROPOSE_MEDIUM,
            owners,
          },
          {
            onLog: (line) => {
              const live = liveHanumanLog(line);
              if (!live) return;
              setStatusText((prev) => appendProgressLine(prev, live));
            },
            onStatus: (st) => {
              const live = liveHanumanStatus(st);
              if (!live) return;
              setStatusText((prev) => appendProgressLine(prev, live));
            },
          }
        );
        const next = packFromEnvelope(envelope);
        if (!next) throw new Error("Reverse-engineer returned an empty envelope");
        const mapped = adoptPack(next, { status: "draft" });
        if (mapped.rootId) setActivePageId(mapped.rootId);
        setStatusIsError(false);
        setStatusText(expressCodebaseDraftReady());
        setPriorRunId(null);
      } catch (e) {
        setStatusIsError(true);
        setStatusText(formatProposeError(e));
      } finally {
        setBusy(false);
      }
    },
    [adoptPack, busy, realizing]
  );

  const handleRealize = useCallback(async () => {
    if (!pack || busy || realizing) return;
    setBusy(true);
    setRealizing(true);
    setRealizeVolumeRootId(pack.root_osn_id);
    setChatOpen(true);
    setStatusIsError(false);
    setStatusText(null);
    setQuoteHighlights([]);
    setChatTitle(CHAT_TITLE_EDIT);
    try {
      const envelopeForRealize = ensurePackRealizeProfile(pack);
      const realized = await realizeUntilDone(
        {
          osng_envelope: envelopeForRealize,
          ...(priorRunId ? { prior_run_id: priorRunId } : {}),
        },
        {
          onLog: (line) => {
            const live = liveHanumanLog(line);
            if (!live) return;
            setStatusText((prev) => appendProgressLine(prev, live));
          },
        }
      );
      const handoff = realized.handoff || {};
      const runId = String(handoff.run_id || "").trim();
      if (!runId) throw new Error("Realize completed without a run_id");

      const extra = await subgraphIds(handoff);
      const evidence = await listRunEvidence(
        { root_osn_id: pack.root_osn_id, nodes: pack.nodes },
        runId,
        extra
      );

      let sudUrl: string | null = null;
      let sudText: string | null = null;
      let sudMediaKind: "software" | "document" | null = null;
      let sudError: string | null = null;
      try {
        const sud = await fetchBudText(runId, handoff.plugin_id);
        sudUrl = sud.url || null;
        sudText = sud.text ?? null;
        sudMediaKind = sud.media_kind || null;
        sudError = sud.error || null;
      } catch (e) {
        sudError = e instanceof Error ? e.message : String(e);
      }

      const cohort = Array.from(
        new Set([
          ...packNodeIds(pack),
          ...extra.map(String),
          ...(evidence.osn_ids || []).map(String),
        ])
      ).filter(Boolean);

      const incoming = samplesFromRun({
        runId,
        cohortOsnIds: cohort,
        targets: evidence.targets || [],
        pack,
        sudUrl,
        sudText,
        sudMediaKind,
        sudError,
      });

      // Targets may include cited OSNs not present in the open pack nodes.
      // Still record them so opening those volumes later shows chips.
      for (const target of evidence.targets || []) {
        const osnId = String(target.osn_id || "").trim();
        if (!osnId || incoming[osnId]) continue;
        incoming[osnId] = {
          osnId,
          runId,
          cohortOsnIds: cohort,
          approved: false,
          revision: "current",
          evidenceId: String(target.evidence_id || ""),
          kind: String(target.kind || ""),
          artifactUrl: resolveGtihAbsoluteUrl(
            target.artifact?.url ? String(target.artifact.url) : null
          ),
          mediaType: target.artifact?.media_type
            ? String(target.artifact.media_type)
            : null,
          notes: target.notes ? String(target.notes) : null,
          sudUrl,
          sudText,
          sudMediaKind,
          sudError,
        };
      }

      setSamples((prev) => replaceRunSamples(prev, incoming));
      setPriorRunId(runId);
      setStatusIsError(false);
      setStatusText("Realization completed.");
    } catch (e) {
      setStatusIsError(true);
      setStatusText(formatRealizeError(e));
    } finally {
      setBusy(false);
      setRealizing(false);
      setRealizeVolumeRootId(null);
    }
  }, [busy, pack, priorRunId, realizing]);

  const volumeMembers = useMemo(() => nativeMemberIds(pack), [pack]);
  const volumeMark = useMemo(
    () => volumePresentation(volumeMembers, samples),
    [volumeMembers, samples]
  );
  const modalSamples = useMemo(
    () => currentSamplesInOrder(volumeMembers, samples),
    [volumeMembers, samples]
  );

  const focusOsnName = useMemo(() => {
    if (!pack) return "";
    const id = activePageId || pack.root_osn_id;
    return pages[id]?.title || "";
  }, [activePageId, pack, pages]);

  const pageOrder = useMemo(
    () => treeData.map((t) => t.id),
    [treeData]
  );

  const openEvidence = useCallback(
    (osnId: string) => {
      setEvidenceFocusOsnId(osnId);
      setActivePageId(osnId);
      setScrollAnchor("doe");
      setTimeout(() => setScrollAnchor(null), 100);
      void openModalAfterPlayfieldDim(() => setEvidenceOpen(true));
    },
    [openModalAfterPlayfieldDim]
  );

  /** One-click jump from a chat title mention — same as left-panel OSN select (article top). */
  const openOsnFromChat = useCallback<OpenOsnFromChat>((osnId, quoteSourceMarkdown) => {
    if (!osnId) return;
    // Last click wins: replace markers with this message's blockquotes (or clear).
    setQuoteHighlights(extractMarkdownBlockquotes(quoteSourceMarkdown || ""));
    // Return to the playfield immediately — do not leave contentDimmed/pointer-events:none
    // stuck from the evidence modal open choreography.
    setEvidenceOpen(false);
    setModalPending(false);
    setPlayfieldDimmed(false);
    setScrollAnchor(null);
    setActivePageId(osnId);
    setFocusEpoch((n) => n + 1);
  }, []);

  /** Stable handler — EvidenceModal must not re-fire focus on every parent render. */
  const focusEvidenceSample = useCallback((osnId: string) => {
    setActivePageId(osnId);
    setScrollAnchor("doe");
    setTimeout(() => setScrollAnchor(null), 100);
  }, []);

  return (
    <div className="flex flex-col h-screen bg-bg-primary">
      <TopBar chatOpen={chatOpen} onToggleChat={() => setChatOpen((v) => !v)} />

      <div className="flex flex-1 min-h-0 gap-0 pb-2.5 pr-2.5">
        <Sidebar
          treeData={treeData}
          activeItemId={activePageId}
          onItemClick={setActivePageId}
          onAnchorClick={handleAnchorClick}
          onCreateVolume={handleCreateVolume}
          onOpenLibrary={handleOpenLibrary}
          onRealize={() => void handleRealize()}
          onReverseEngineer={() => setReverseEngineerOpen(true)}
          canRealize={!!pack}
          realizing={realizing}
          reverseEngineering={busy && !realizing}
          busy={busy}
          volumeMark={volumeMark}
          volumeRootId={pack?.root_osn_id || null}
        />

        <div className="flex-1 min-w-0" data-tegria-playfield-shell>
          <DocumentView
            pageId={activePageId}
            pages={pages}
            pageOrder={pageOrder}
            scrollToAnchor={scrollAnchor}
            samples={samples}
            contentDimmed={playfieldDimmed}
            contentDimMs={PLAYFIELD_DIM_MS}
            focusEpoch={focusEpoch}
            quoteHighlights={quoteHighlights}
            onPageFocus={setActivePageId}
            onOutcomeEdit={handleOutcomeEdit}
            onOpenEvidence={openEvidence}
          />
        </div>

        {chatOpen && (
          <div className="w-[var(--chat-width)] shrink-0 ml-2.5">
            <ChatPanel
              onClose={() => setChatOpen(false)}
              onSend={handleProposeOrEdit}
              busy={busy}
              statusText={statusText}
              statusIsError={statusIsError}
              chatTitle={chatTitle || (pack ? CHAT_TITLE_EDIT : CHAT_TITLE_NEW_VOLUME)}
              contextLabel={
                pack && focusOsnName ? focusOsnName : ""
              }
              placeholder={
                pack ? "Ask for a change…" : "Express your desired outcome.."
              }
              pack={pack}
              onOpenOsn={openOsnFromChat}
            />
          </div>
        )}
      </div>

      <GardenBoardModal
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        onOpenVolume={handleOpenVolumeFromLibrary}
        focusOsnId={activePageId}
        realizing={realizing}
        realizeVolumeRootId={realizeVolumeRootId}
      />

      {pack && evidenceFocusOsnId ? (
        <EvidenceModal
          open={evidenceOpen}
          onClose={() => setEvidenceOpen(false)}
          pack={pack}
          samples={modalSamples}
          initialOsnId={evidenceFocusOsnId}
          onFocusSample={focusEvidenceSample}
          onApproveChange={(osnId, approved) => {
            setSamples((prev) => {
              const cur = prev[osnId];
              if (!cur || cur.revision !== "current") return prev;
              return { ...prev, [osnId]: { ...cur, approved } };
            });
          }}
          onOpenOsn={openOsnFromChat}
        />
      ) : null}

      <ReverseEngineerModal
        open={reverseEngineerOpen}
        busy={busy}
        onClose={() => setReverseEngineerOpen(false)}
        onSubmit={(payload) => void handleReverseEngineer(payload)}
      />
    </div>
  );
}
