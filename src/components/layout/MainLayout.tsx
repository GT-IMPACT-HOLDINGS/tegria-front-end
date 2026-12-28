import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { actorFor } from "../../lib/actorContext";
import {
  SAMPLES_GARDEN_ID,
  type GardenSourceId,
} from "../../lib/gardenSource";
import { adoptPackIntoGarden } from "../../lib/git/adoptPack";
import {
  getStoredIdentity,
  onIdentityChange,
  refreshIdentity,
  type GitHubIdentity,
} from "../../lib/git/githubPatAuth";
import { listGardenBindings } from "../../lib/git/gardenBindings";
import { createGitHubPackageGardenSource } from "../../lib/git/gitHubGardenSource";
import {
  formatGitError,
  volumeFromLoaded,
} from "../../lib/git/githubPackageRepo";
import {
  flushPendingQuietCommit,
  getPackageSnapshot,
  requestQuietCommit as enqueueQuietCommit,
} from "../../lib/git/quietCommitScheduler";
import { graphForWrite0_4 } from "../../lib/osngGraph";
import { getGarden, getVolume } from "../../lib/osngStoreClient";
import {
  isGitPackGardenId,
} from "../../lib/packSession";
import { registerSessionDraftPack } from "../../lib/sessionGardenDrafts";
import {
  applySessionToVolumeEnvelope,
  effectiveGraph,
  envelopeFromSessionPool,
  mergeSessionIntoGarden,
  type NodeGraph,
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
  nodeById,
  packNodeIds,
  replaceRunSamples,
  samplesFromRun,
  volumePresentation,
  withOutcomeText,
  type OsngPack,
  type SessionSample,
} from "../../lib/packSession";
import { extractMarkdownBlockquotes } from "../../lib/osnQuoteHighlight";
import {
  blockedEditNote,
  canMutateOsn,
  reconcileEditTurn,
  stampOwner,
} from "../../lib/ownership";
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
  /** Always-current pack for session-end quiet commits (avoids stale closures). */
  const packRef = useRef<OsngPack | null>(null);
  packRef.current = pack;
  /**
   * Garden that owns the open cockpit pack (Samples or git:owner/repo).
   * Null for propose/create drafts not yet bound to a garden. Phase 4+ uses
   * this for quiet commits / Sync; Samples stays non-writable for Git.
   */
  const [packGardenId, setPackGardenId] = useState<GardenSourceId | null>(
    null
  );
  const packGardenIdRef = useRef<GardenSourceId | null>(null);
  packGardenIdRef.current = packGardenId;
  /** Last gallery tab (Samples / git:… / +) — create context when + is used. */
  const lastGalleryTabRef = useRef<string>(SAMPLES_GARDEN_ID);
  /**
   * Garden to bind a new propose into (set on Sidebar +).
   * Git id → auto-adopt after propose; samples/null → session draft on Samples.
   */
  const pendingCreateGardenIdRef = useRef<GardenSourceId | null>(null);
  /**
   * How the current unbound draft was created. Only "intent" (Sidebar +)
   * drafts are stamped with the adopter's ownership; "codebase"
   * (reverse-engineer) ownership is deferred to v0.2.
   */
  const draftOriginRef = useRef<"intent" | "codebase" | null>(null);
  const [treeStatus, setTreeStatus] = useState<"draft" | "ready">("draft");
  const treeStatusRef = useRef<"draft" | "ready">(treeStatus);
  treeStatusRef.current = treeStatus;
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
  /** GitHub account behind the stored PAT — the Tegria user for ownership. */
  const [me, setMe] = useState<GitHubIdentity | null>(() => getStoredIdentity());
  const meRef = useRef<GitHubIdentity | null>(me);
  meRef.current = me;

  useEffect(() => {
    const unsubscribe = onIdentityChange(() => setMe(getStoredIdentity()));
    void refreshIdentity().then((id) => setMe(id));
    return unsubscribe;
  }, []);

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

  /** Quiet-commit on session end only (blur / page change / edit turn / Sync). */
  const flushQuietCommitNow = useCallback((nextPack?: OsngPack | null) => {
    const gardenId = packGardenIdRef.current;
    if (!isGitPackGardenId(gardenId)) return;
    if (treeStatusRef.current !== "ready") return;
    const target = nextPack ?? packRef.current;
    if (!target) return;
    enqueueQuietCommit(gardenId, target);
  }, []);

  /**
   * Intentional OSN/page navigation (sidebar, chat link, anchors) — not scroll spy.
   * Ends the prior viewing/editing session and flushes any in-memory Git pack edits.
   */
  const selectPage = useCallback(
    (pageId: string) => {
      if (pageId && pageId !== activePageId) {
        flushQuietCommitNow();
      }
      setActivePageId(pageId);
    },
    [activePageId, flushQuietCommitNow]
  );

  const handleAnchorClick = useCallback(
    (pageId: string, anchorId: string) => {
      selectPage(pageId);
      setScrollAnchor(anchorId);
      setTimeout(() => setScrollAnchor(null), 100);
    },
    [selectPage]
  );

  const handleCreateVolume = useCallback(() => {
    const tab = String(lastGalleryTabRef.current || "").trim();
    const priorPackGarden = packGardenIdRef.current;
    // Prefer the gallery tab the user was just on; else the open pack’s garden.
    let createTarget: GardenSourceId | null = null;
    if (isGitPackGardenId(tab)) createTarget = tab;
    else if (tab === SAMPLES_GARDEN_ID) createTarget = SAMPLES_GARDEN_ID;
    else if (isGitPackGardenId(priorPackGarden)) createTarget = priorPackGarden;
    else if (priorPackGarden === SAMPLES_GARDEN_ID) createTarget = SAMPLES_GARDEN_ID;
    pendingCreateGardenIdRef.current = createTarget;
    flushQuietCommitNow();
    setChatTitle(CHAT_TITLE_NEW_VOLUME);
    setChatOpen(true);
    setStatusText(null);
    setStatusIsError(false);
    setPages({});
    setTreeData([]);
    setActivePageId("");
    setPack(null);
    packRef.current = null;
    setPackGardenId(null);
    setTreeStatus("draft");
    draftOriginRef.current = null;
    setPriorRunId(null);
  }, [flushQuietCommitNow]);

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
      const gardenId = String(selection.gardenId || "").trim();
      if (!gardenId) {
        throw new Error("Open selection is missing gardenId.");
      }
      pendingCreateGardenIdRef.current = null;

      // Land in-memory Git edits before any Git read; await so reopen cannot race.
      flushQuietCommitNow();
      await flushPendingQuietCommit();

      // Same Git garden already open: keep cockpit memory (source of truth until Sync).
      // Re-fetching can return browser-cached Git contents and wipe fresher local edits.
      const focusId =
        selection.focusOsnId || selection.volumeRootId || "";
      const mem = packRef.current;
      if (
        isGitPackGardenId(gardenId) &&
        gardenId === packGardenIdRef.current &&
        mem &&
        (mem.nodes || []).some((n) => String(n.id || "") === focusId)
      ) {
        setActivePageId(focusId);
        setLibraryOpen(false);
        setStatusText(null);
        setStatusIsError(false);
        setChatTitle(CHAT_TITLE_EDIT);
        return;
      }

      let next: OsngPack | null = null;

      if (gardenId === SAMPLES_GARDEN_ID) {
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
        next = packFromEnvelope(withSession);
      } else {
        const binding = listGardenBindings().find((b) => b.id === gardenId);
        if (!binding) {
          throw new Error(
            "That Git garden is no longer connected. Reconnect it from the + tab."
          );
        }
        try {
          const source = createGitHubPackageGardenSource(binding);
          const envelope = await source.loadVolume(selection.volumeRootId);
          next = packFromEnvelope(envelope);
        } catch (e) {
          throw new Error(formatGitError(e));
        }
      }

      if (!next) throw new Error("Volume envelope was empty");
      const mapped = adoptPack(next, { status: "ready" });
      setPackGardenId(gardenId);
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
    [adoptPack, flushQuietCommitNow]
  );

  /**
   * Gallery link edit on the open pack's Git garden: re-derive the volume from
   * the in-memory branch snapshot + session graph edit, without waiting for Git.
   * Existing pack nodes keep their content; only graph and membership change.
   */
  const applyGardenGraphEditLocally = useCallback(
    (gardenId: string) => {
      const current = packRef.current;
      if (!current || packGardenIdRef.current !== gardenId) return;
      const snap = getPackageSnapshot(gardenId);
      if (!snap) return;
      const byId = new Map(snap.byId);
      for (const [id, raw] of snap.byId) {
        const graph = effectiveGraph({ id, graph: raw.graph as NodeGraph | null });
        byId.set(id, { ...raw, graph: graphForWrite0_4(graph) });
      }
      const rebuilt = packFromEnvelope(
        volumeFromLoaded({ ...snap, byId }, current.root_osn_id)
      );
      if (!rebuilt) return;
      const prior = new Map(
        (current.nodes || []).map((n) => [String(n.id || ""), n])
      );
      const nodes = (rebuilt.nodes || []).map((n) => {
        const kept = prior.get(String(n.id || ""));
        return kept ? { ...kept, graph: n.graph } : n;
      });
      adoptPack({ ...current, nodes }, { status: "ready" });
    },
    [adoptPack]
  );

  /** Field blur from DocumentView EditableBlock — ends the editing session. */
  /** Ownership gate for the open cockpit pack (Git gardens only). */
  const canEditOsn = useCallback(
    (osnId: string): boolean => {
      const current = packRef.current;
      if (!current) return true;
      return canMutateOsn(
        nodeById(current, osnId),
        meRef.current,
        isGitPackGardenId(packGardenIdRef.current)
      );
    },
    []
  );

  /** GT3 usage attribution for the open pack: current user + its Git garden repo. */
  const getActor = useCallback(
    () => actorFor(meRef.current, packGardenIdRef.current),
    []
  );

  const handleOutcomeEdit = useCallback(
    (osnId: string, field: "output_spec" | "doe", text: string) => {
      if (!canEditOsn(osnId)) return;
      setPack((prev) => {
        if (!prev) return prev;
        const next = withOutcomeText(prev, osnId, field, text);
        if (next === prev) return prev;
        const mapped = mapOsngEnvelopeToTegria(next, { status: treeStatus });
        setPages(mapped.pages);
        setTreeData(mapped.tree);
        setSamples((s) => markInvolvedEarlier(s, packNodeIds(next)));
        if (treeStatus === "draft") registerSessionDraftPack(next);
        packRef.current = next;
        // Session end: contentEditable already deferred pack update until blur.
        flushQuietCommitNow(next);
        return next;
      });
    },
    [canEditOsn, flushQuietCommitNow, treeStatus]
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
              actor: actorFor(meRef.current, pendingCreateGardenIdRef.current),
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
          const proposed = packFromEnvelope(envelope);
          if (!proposed) throw new Error("Propose returned an empty envelope");
          const createTarget = pendingCreateGardenIdRef.current;
          pendingCreateGardenIdRef.current = null;
          const creator = meRef.current;
          // Git-garden "+": the user who pressed + owns every proposed OSN.
          const next =
            createTarget && isGitPackGardenId(createTarget) && creator
              ? stampOwner(proposed, creator)
              : proposed;
          if (createTarget && isGitPackGardenId(createTarget)) {
            // Bind into the Git garden the user was in when they hit + (no Samples draft).
            const mapped = adoptPack(next, { status: "ready" });
            try {
              const result = await adoptPackIntoGarden({
                gardenId: createTarget,
                pack: next,
              });
              draftOriginRef.current = null;
              setPackGardenId(createTarget);
              if (mapped.rootId) setActivePageId(mapped.rootId);
              setChatTitle(CHAT_TITLE_EDIT);
              setStatusIsError(false);
              setStatusText(
                `Proposed into garden on ${result.workingBranch}. Quiet commits and Sync are enabled.`
              );
              setPriorRunId(null);
            } catch (adoptErr) {
              // Keep cockpit pack; fall back to Samples session draft + manual Adopt.
              adoptPack(next, { status: "draft" });
              draftOriginRef.current = "intent";
              setPackGardenId(null);
              if (mapped.rootId) setActivePageId(mapped.rootId);
              setChatTitle(CHAT_TITLE_EDIT);
              setStatusIsError(true);
              setStatusText(
                `Propose succeeded, but adopt into the Git garden failed: ${formatGitError(adoptErr)}. Use Adopt into garden, or fix the connection.`
              );
              setPriorRunId(null);
            }
          } else {
            const mapped = adoptPack(next, { status: "draft" });
            draftOriginRef.current = "intent";
            setPackGardenId(null);
            if (mapped.rootId) setActivePageId(mapped.rootId);
            setChatTitle(CHAT_TITLE_EDIT);
            setStatusIsError(false);
            setStatusText(expressDraftReady());
            setPriorRunId(null);
          }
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
            actor: actorFor(meRef.current, packGardenIdRef.current),
            onLog: (line) => {
              const live = liveHanumanLog(line);
              if (!live) return;
              setStatusText((prev) => appendProgressLine(prev, live));
            },
          }
        );
        const returned = packFromEnvelope(result.envelope);
        // Git-bound packs: restore ownership Hanuman strips, own new OSNs,
        // and drop changes to OSNs owned by others.
        const reconciled =
          returned &&
          isGitPackGardenId(packGardenIdRef.current) &&
          treeStatusRef.current === "ready"
            ? reconcileEditTurn(pack, returned, meRef.current)
            : null;
        const revised = reconciled ? reconciled.pack : returned;
        const blockedNote = reconciled
          ? blockedEditNote(reconciled.blockedIds)
          : "";
        if (revised) {
          const mapped = adoptPack(revised, {
            status: treeStatus,
            markEarlier: true,
          });
          packRef.current = revised;
          // Propose/Edit turn complete — session end for chat-driven pack changes.
          flushQuietCommitNow(revised);
          if (activePageId && mapped.pages[activePageId]) {
            /* keep focus */
          } else if (mapped.rootId) {
            setActivePageId(mapped.rootId);
          }
        }
        setStatusIsError(false);
        const reply = String(result.reply || "").trim() || "System pack updated.";
        setStatusText(blockedNote ? `${reply} ${blockedNote}` : reply);
      } catch (e) {
        setStatusIsError(true);
        setStatusText(formatProposeError(e));
      } finally {
        setBusy(false);
      }
    },
    [activePageId, adoptPack, flushQuietCommitNow, pack, treeStatus]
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
            actor: actorFor(meRef.current, null),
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
        draftOriginRef.current = "codebase";
        setPackGardenId(null);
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
      const actor = actorFor(meRef.current, packGardenIdRef.current);
      const realized = await realizeUntilDone(
        {
          osng_envelope: envelopeForRealize,
          ...(priorRunId ? { prior_run_id: priorRunId } : {}),
        },
        {
          actor,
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
        extra,
        { actor }
      );

      let sudUrl: string | null = null;
      let sudText: string | null = null;
      let sudMediaKind: "software" | "document" | null = null;
      let sudError: string | null = null;
      try {
        const sud = await fetchBudText(runId, handoff.plugin_id, { actor });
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
      selectPage(osnId);
      setScrollAnchor("doe");
      setTimeout(() => setScrollAnchor(null), 100);
      void openModalAfterPlayfieldDim(() => setEvidenceOpen(true));
    },
    [openModalAfterPlayfieldDim, selectPage]
  );

  /** One-click jump from a chat title mention — same as left-panel OSN select (article top). */
  const openOsnFromChat = useCallback<OpenOsnFromChat>(
    (osnId, quoteSourceMarkdown) => {
      if (!osnId) return;
      // Last click wins: replace markers with this message's blockquotes (or clear).
      setQuoteHighlights(extractMarkdownBlockquotes(quoteSourceMarkdown || ""));
      // Return to the playfield immediately — do not leave contentDimmed/pointer-events:none
      // stuck from the evidence modal open choreography.
      setEvidenceOpen(false);
      setModalPending(false);
      setPlayfieldDimmed(false);
      setScrollAnchor(null);
      selectPage(osnId);
      setFocusEpoch((n) => n + 1);
    },
    [selectPage]
  );

  /** Stable handler — EvidenceModal must not re-fire focus on every parent render. */
  const focusEvidenceSample = useCallback(
    (osnId: string) => {
      selectPage(osnId);
      setScrollAnchor("doe");
      setTimeout(() => setScrollAnchor(null), 100);
    },
    [selectPage]
  );

  return (
    <div className="flex flex-col h-screen bg-bg-primary">
      <TopBar
        chatOpen={chatOpen}
        onToggleChat={() => setChatOpen((v) => !v)}
        me={me}
      />

      <div className="flex flex-1 min-h-0 gap-0 pb-2.5 pr-2.5">
        <Sidebar
          treeData={treeData}
          activeItemId={activePageId}
          onItemClick={selectPage}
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
          canEditOsn={canEditOsn}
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
            canEditOsn={canEditOsn}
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
              adoptTargets={
                treeStatus === "draft" && pack
                  ? listGardenBindings().map((b) => ({
                      id: b.id,
                      label: b.label,
                    }))
                  : []
              }
              onAdoptToGarden={
                treeStatus === "draft" && pack
                  ? async (gardenId) => {
                      if (!pack) return;
                      setBusy(true);
                      setStatusIsError(false);
                      try {
                        // "+" (intent) drafts: the adopter owns every OSN.
                        // Reverse-engineer drafts keep their labels (v0.2).
                        const adopter = meRef.current;
                        const toAdopt =
                          draftOriginRef.current === "intent" && adopter
                            ? stampOwner(pack, adopter)
                            : pack;
                        const result = await adoptPackIntoGarden({
                          gardenId,
                          pack: toAdopt,
                        });
                        if (toAdopt !== pack) {
                          adoptPack(toAdopt, { status: "ready" });
                          packRef.current = toAdopt;
                        }
                        draftOriginRef.current = null;
                        setPackGardenId(gardenId);
                        setTreeStatus("ready");
                        setStatusText(
                          `Adopted into garden on ${result.workingBranch}. Quiet commits and Sync are enabled.`
                        );
                      } catch (e) {
                        setStatusIsError(true);
                        setStatusText(formatGitError(e));
                      } finally {
                        setBusy(false);
                      }
                    }
                  : undefined
              }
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
        preferredGardenId={packGardenId}
        me={me}
        onActiveGardenTabChange={(tabId) => {
          lastGalleryTabRef.current = tabId;
        }}
        onGardenDisconnected={(gardenId) => {
          if (packGardenId === gardenId) {
            flushQuietCommitNow();
            setPack(null);
            packRef.current = null;
            setPackGardenId(null);
            setPages({});
            setTreeData([]);
            setActivePageId("");
            setTreeStatus("draft");
            setPriorRunId(null);
            setStatusText(null);
            setStatusIsError(false);
          }
        }}
        onGardenGraphEdited={applyGardenGraphEditLocally}
        onGardenSynced={(gardenId) => {
          if (packGardenId !== gardenId || !pack) return;
          // Reload open volume from the post-Sync working branch tip.
          void (async () => {
            try {
              const binding = listGardenBindings().find((b) => b.id === gardenId);
              if (!binding) return;
              const source = createGitHubPackageGardenSource(binding);
              const envelope = await source.loadVolume(pack.root_osn_id);
              const next = packFromEnvelope(envelope);
              if (!next) return;
              adoptPack(next, { status: "ready" });
            } catch (e) {
              setStatusIsError(true);
              setStatusText(formatGitError(e));
            }
          })();
        }}
      />

      {pack && evidenceFocusOsnId ? (
        <EvidenceModal
          open={evidenceOpen}
          onClose={() => setEvidenceOpen(false)}
          pack={pack}
          samples={modalSamples}
          initialOsnId={evidenceFocusOsnId}
          onFocusSample={focusEvidenceSample}
          canApproveOsn={canEditOsn}
          getActor={getActor}
          onApproveChange={(osnId, approved) => {
            if (!canEditOsn(osnId)) return;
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
