import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon, PlusIcon } from "../icons";
import {
  ADD_GARDEN_TAB_ID,
  createSamplesGardenSource,
  SAMPLES_GARDEN_ID,
  type GalleryTabId,
  type GardenSource,
} from "../../lib/gardenSource";
import {
  listGardenBindings,
  makeGitGardenId,
  parseOwnerRepo,
  removeGardenBinding,
  upsertGardenBinding,
} from "../../lib/git/gardenBindings";
import { createGitHubPackageGardenSource } from "../../lib/git/gitHubGardenSource";
import {
  EmptyRepositoryError,
  ensureWorkingBranch,
  formatGitError,
  initializeEmptyPackageRepo,
  loadPackageRepo,
} from "../../lib/git/githubPackageRepo";
import {
  ensureValidStoredPat,
  getStoredPat,
} from "../../lib/git/githubPatAuth";
import {
  clearPackageSnapshot,
  commitGardenGraphEdits,
} from "../../lib/git/quietCommitScheduler";
import {
  abortSyncGarden,
  commitConflictResolution,
  syncLandGarden,
  type SyncConflictFile,
} from "../../lib/git/syncLand";
import { formatStoreError, type StoreGarden } from "../../lib/osngStoreClient";
import type { GitHubIdentity } from "../../lib/git/githubPatAuth";
import {
  beginEditSession,
  currentUserOwesAttestation,
  dropAllTeamOffers,
  dropTeamOffer,
  endEditSession,
  evaluateQuietOffer,
  getTeamReviewView,
  refreshTeamReviewNow,
  subscribeTeamReview,
  syncClosedForCurrentUser,
} from "../../lib/git/teamReviewRuntime";
import {
  SYNC_WAIT_HOVER,
  TEAM_ACCEPT_LINE,
  TEAM_OFFER_LINE,
} from "../../lib/git/teamReviewRepo";
import { canMutateOsn } from "../../lib/ownership";
import {
  getSessionSelectedOwners,
  ownersFromGarden,
  setSessionSelectedOwners,
  toggleSessionSelectedOwner,
} from "../../lib/ownerHighlight";
import {
  hasSessionDraftsNotInStore,
  subscribeSessionDrafts,
} from "../../lib/sessionGardenDrafts";
import {
  isGardenLinkPickActive,
  applySessionGraphToGarden,
  clearSessionGraphOverrides,
  mergeSessionIntoGarden,
  subscribeSessionGraph,
} from "../../lib/sessionGraphEdits";
import { useModalPresence } from "../../lib/useModalPresence";
import { usePlayfieldPanelBox } from "../../lib/usePlayfieldPanelBox";
import {
  AddGardenConnectCard,
  type AddGardenConnectPayload,
} from "./AddGardenConnectCard";
import { ConflictResolvePanel } from "./ConflictResolvePanel";
import {
  FOCUS_BREATH_PERIOD_S,
  GardenTopBoard,
  type GardenOpenSelection,
} from "./GardenTopBoard";
import { OwnerHighlightDropdown } from "./OwnerHighlightDropdown";

interface GardenBoardModalProps {
  open: boolean;
  onClose: () => void;
  onOpenVolume: (selection: GardenOpenSelection) => Promise<void>;
  focusOsnId?: string;
  /** True while Realize is running — locked realize cone pulses. */
  realizing?: boolean;
  /** Volume root frozen at Realize start for the pulsing constellation. */
  realizeVolumeRootId?: string | null;
  /** Git garden currently running a team Realize. */
  teamRealizeGardenId?: string | null;
  teamRealizeVolumeRootId?: string | null;
  /** After a quiet Sync, start team Realize from a volume click. */
  onTeamRealize?: (gardenId: string, volumeRootId: string) => Promise<void>;
  /** Git wait status shown on the gallery while the offer is being accepted. */
  teamRealizeStatus?: string | null;
  /** Prefer this garden tab when the gallery opens (open pack’s garden). */
  preferredGardenId?: string | null;
  /** Current user (GitHub identity) — gates link edits on Git boards. */
  me?: GitHubIdentity | null;
  /** Fired when the gallery tab changes (Samples / Git / +). */
  onActiveGardenTabChange?: (tabId: string) => void;
  /** Fired after a Git garden is disconnected (clear pack if it owned the cockpit). */
  onGardenDisconnected?: (gardenId: string) => void;
  /** After Sync lands — parent may refresh open pack from the new working branch. */
  onGardenSynced?: (gardenId: string) => void;
  /** Link edit applied in session (before its commit lands). */
  onGardenGraphEdited?: (gardenId: string) => void;
}

const samplesSource = createSamplesGardenSource();

function sourcesFromBindings(): GardenSource[] {
  return listGardenBindings().map((b) => createGitHubPackageGardenSource(b));
}

export function GardenBoardModal({
  open,
  onClose,
  onOpenVolume,
  focusOsnId,
  realizing = false,
  realizeVolumeRootId = null,
  teamRealizeGardenId = null,
  teamRealizeVolumeRootId = null,
  onTeamRealize,
  teamRealizeStatus = null,
  preferredGardenId = null,
  me = null,
  onActiveGardenTabChange,
  onGardenDisconnected,
  onGardenSynced,
  onGardenGraphEdited,
}: GardenBoardModalProps) {
  const [gitSources, setGitSources] = useState<GardenSource[]>(() =>
    sourcesFromBindings()
  );
  const [activeTab, setActiveTab] = useState<GalleryTabId>(SAMPLES_GARDEN_ID);
  const [garden, setGarden] = useState<StoreGarden | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [emptyRepo, setEmptyRepo] = useState<{
    token: string;
    owner: string;
    repo: string;
  } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [tabBreath, setTabBreath] = useState(1);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [conflictFiles, setConflictFiles] = useState<SyncConflictFile[] | null>(
    null
  );
  const [opening, setOpening] = useState(false);
  const [teamAccepting, setTeamAccepting] = useState(false);
  const [teamAcceptVolumeRootId, setTeamAcceptVolumeRootId] = useState<
    string | null
  >(null);
  const [reviewEpoch, setReviewEpoch] = useState(0);

  useEffect(() => {
    const anyBuilding = gitSources.some((src) => {
      if (src.kind !== "git") return false;
      return (
        currentUserOwesAttestation(src.id) &&
        getTeamReviewView(src.id).coordination.open?.status === "building"
      );
    });
    if (!anyBuilding) {
      setTabBreath(1);
      return;
    }
    let raf = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const t = (now - started) / 1000;
      setTabBreath(
        0.45 +
          0.55 *
            (0.5 +
              0.5 * Math.sin((2 * Math.PI * t) / FOCUS_BREATH_PERIOD_S))
      );
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [gitSources, reviewEpoch]);
  const [selectedOwners, setSelectedOwners] = useState<string[]>(() =>
    getSessionSelectedOwners()
  );
  const [graphEpoch, setGraphEpoch] = useState(0);
  const { mounted, style: fadeStyle } = useModalPresence(open);
  const panelBox = usePlayfieldPanelBox(mounted);

  const sourcesById = useMemo(() => {
    const map = new Map<string, GardenSource>();
    map.set(samplesSource.id, samplesSource);
    for (const src of gitSources) map.set(src.id, src);
    return map;
  }, [gitSources]);

  const activeSource =
    activeTab === ADD_GARDEN_TAB_ID ? null : sourcesById.get(activeTab) ?? null;
  const showSamplesBoard = activeTab === SAMPLES_GARDEN_ID;
  const showAddCard = activeTab === ADD_GARDEN_TAB_ID;
  const showGitBoard = Boolean(activeSource && activeSource.kind === "git");
  const showBoard = showSamplesBoard || showGitBoard;

  const refreshGitSources = useCallback(() => {
    setGitSources(sourcesFromBindings());
  }, []);

  useEffect(() => {
    if (!open) return;
    refreshGitSources();
    const preferred = String(preferredGardenId || "").trim();
    if (!preferred) return;
    const known = new Set<string>([
      SAMPLES_GARDEN_ID,
      ...listGardenBindings().map((b) => b.id),
    ]);
    if (known.has(preferred)) setActiveTab(preferred);
  }, [open, preferredGardenId, refreshGitSources]);

  useEffect(() => {
    onActiveGardenTabChange?.(activeTab);
  }, [activeTab, onActiveGardenTabChange]);

  useEffect(() => {
    const bump = () => setGraphEpoch((n) => n + 1);
    const offGraph = subscribeSessionGraph(bump);
    const offDrafts = subscribeSessionDrafts(bump);
    const offReview = subscribeTeamReview(() => setReviewEpoch((n) => n + 1));
    return () => {
      offGraph();
      offDrafts();
      offReview();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      void dropAllTeamOffers();
      return;
    }
    void refreshTeamReviewNow();
  }, [open]);

  const previousTabRef = useRef<GalleryTabId>(activeTab);
  useEffect(() => {
    const previous = previousTabRef.current;
    previousTabRef.current = activeTab;
    if (!open || previous === activeTab) return;
    if (previous === SAMPLES_GARDEN_ID || previous === ADD_GARDEN_TAB_ID) return;
    void dropTeamOffer(previous);
  }, [activeTab, open]);

  useEffect(() => {
    if (!open) return;
    if (!activeSource) {
      setGarden(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    activeSource
      .loadGarden()
      .then((g) => {
        if (!cancelled) {
          if (activeSource.kind === "git") {
            clearSessionGraphOverrides(g.nodes.map((n) => n.id));
          }
          setGarden(g);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setGarden(null);
          setError(
            activeSource.kind === "git" ? formatGitError(e) : formatStoreError(e)
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeSource]);

  useEffect(() => {
    if (!open) return;
    setSelectedOwners(getSessionSelectedOwners());
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (isGardenLinkPickActive()) return;
        void dropAllTeamOffers();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const mergedGarden = useMemo(
    () => {
      if (!garden) return null;
      // Samples also pools session drafts; Git boards only apply link edits.
      return showSamplesBoard
        ? mergeSessionIntoGarden(garden)
        : applySessionGraphToGarden(garden);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [garden, graphEpoch, showSamplesBoard]
  );
  const owners = useMemo(
    () => ownersFromGarden(mergedGarden),
    [mergedGarden]
  );
  const selectedSet = useMemo(() => new Set(selectedOwners), [selectedOwners]);
  const activeGitId =
    activeSource && activeSource.kind === "git" ? activeSource.id : null;
  const reviewView = activeGitId ? getTeamReviewView(activeGitId) : null;
  const offerVisible = Boolean(reviewView?.offer && showGitBoard);
  const openReview = reviewView?.coordination.open || null;
  const syncClosed = activeGitId ? syncClosedForCurrentUser(activeGitId) : false;
  void reviewEpoch;

  const showDraftHint = useMemo(
    () =>
      Boolean(
        showSamplesBoard &&
          garden &&
          hasSessionDraftsNotInStore(garden.nodes || [])
      ),
    [garden, graphEpoch, showSamplesBoard]
  );

  function handleToggleOwner(owner: string) {
    const next = toggleSessionSelectedOwner(owner);
    setSessionSelectedOwners(next);
    setSelectedOwners(next);
  }

  async function handleConnect(payload: AddGardenConnectPayload) {
    setConnecting(true);
    setConnectError(null);
    setEmptyRepo(null);
    let token = "";
    try {
      token = await ensureValidStoredPat(
        payload.token.trim() || getStoredPat() || undefined
      );
      const { owner, repo } = parseOwnerRepo(payload.ownerRepo);
      const gardenId = makeGitGardenId(owner, repo);
      const prior = listGardenBindings().find((b) => b.id === gardenId);
      const loaded = await loadPackageRepo(token, owner, repo);
      // Soft-fail branch create: org PATs may allow Contents read but block createRef.
      // Gallery still opens from default tip; quiet commits/Sync create the branch later.
      const workingBranch = await ensureWorkingBranch({
        token,
        owner,
        repo,
        defaultBranch: loaded.defaultBranch,
        preferred: prior?.workingBranch ?? null,
        allowReadFallback: true,
      });
      const binding = upsertGardenBinding({
        id: gardenId,
        owner,
        repo,
        label: `${owner}/${repo}`,
        defaultBranch: loaded.defaultBranch,
        workingBranch,
        openPrNumber: prior?.openPrNumber ?? null,
      });
      refreshGitSources();
      setActiveTab(binding.id);
      setConnectError(null);
      setConflictFiles(null);
      setSyncMessage(
        workingBranch
          ? null
          : "Connected in read mode: GitHub blocked creating a working branch (403 createRef). Board loads from the default branch. Quiet commits/Sync need Contents write (and org fine-grained PAT policy allowing ref creation)."
      );
    } catch (e) {
      if (e instanceof EmptyRepositoryError) {
        setEmptyRepo({ token, owner: e.owner, repo: e.repo });
      }
      setConnectError(formatGitError(e));
    } finally {
      setConnecting(false);
    }
  }

  async function handleInitializeEmptyRepo(title: string) {
    if (!emptyRepo) return;
    const { token, owner, repo } = emptyRepo;
    setConnecting(true);
    setConnectError(null);
    try {
      await initializeEmptyPackageRepo({ token, owner, repo, title });
    } catch (e) {
      setConnectError(formatGitError(e));
      setConnecting(false);
      return;
    }
    await handleConnect({ token, ownerRepo: `${owner}/${repo}` });
  }

  async function handleGraphEdited() {
    if (!activeSource || activeSource.kind !== "git") return;
    const began = await beginEditSession(activeSource.id);
    if (!began.ok) {
      setError(began.message);
      return;
    }
    onGardenGraphEdited?.(activeSource.id);
    try {
      await commitGardenGraphEdits(activeSource.id);
      // Reload so the open pack and later board loads see the committed graph.
      const g = await activeSource.loadGarden();
      clearSessionGraphOverrides(g.nodes.map((n) => n.id));
      setGarden(g);
      onGardenSynced?.(activeSource.id);
      await endEditSession(activeSource.id);
    } catch (e) {
      setError(formatGitError(e));
    }
  }

  function handleDisconnectActiveGit() {
    if (!activeSource || activeSource.kind !== "git") return;
    const id = activeSource.id;
    clearPackageSnapshot(id);
    removeGardenBinding(id);
    setConflictFiles(null);
    setSyncMessage(null);
    refreshGitSources();
    setActiveTab(SAMPLES_GARDEN_ID);
    setGarden(null);
    setError(null);
    onGardenDisconnected?.(id);
  }

  async function runSyncForActiveGit() {
    if (!activeSource || activeSource.kind !== "git") return;
    setSyncing(true);
    setSyncMessage(null);
    setError(null);
    try {
      const result = await syncLandGarden(activeSource.id);
      refreshGitSources();
      if (result.status === "landed") {
        setConflictFiles(null);
        setSyncMessage(
          `Synced onto ${result.defaultBranch} (manifest rebuilt). New working branch: ${result.workingBranch}`
        );
        // Reload garden board from the fresh working branch tip.
        const g = await activeSource.loadGarden();
        clearSessionGraphOverrides(g.nodes.map((n) => n.id));
        setGarden(g);
        onGardenSynced?.(activeSource.id);
      } else if (result.status === "conflict") {
        setConflictFiles(result.files);
        setSyncMessage(result.message);
      } else if (result.status === "noop") {
        setConflictFiles(null);
        setSyncMessage(result.message);
        const open = getTeamReviewView(activeSource.id).coordination.open;
        if (result.pulled || open) {
          const g = await activeSource.loadGarden();
          clearSessionGraphOverrides(g.nodes.map((n) => n.id));
          setGarden(g);
          onGardenSynced?.(activeSource.id);
        }
      } else if (result.status === "drift") {
        setConflictFiles(null);
        setError(result.message);
      } else {
        setSyncMessage(result.message);
      }
      if (
        result.status === "landed" ||
        result.status === "noop"
      ) {
        await evaluateQuietOffer(activeSource.id);
      }
    } catch (e) {
      setError(formatGitError(e));
    } finally {
      setSyncing(false);
    }
  }

  async function handleConflictChoose(path: string, side: "ours" | "theirs") {
    if (!activeSource || activeSource.kind !== "git" || !conflictFiles) return;
    const row = conflictFiles.find((f) => f.path === path);
    if (!row) return;
    const content = side === "ours" ? row.ours : row.theirs;
    if (content == null) return;
    setSyncing(true);
    try {
      await commitConflictResolution({
        gardenId: activeSource.id,
        path,
        content,
      });
      setConflictFiles((prev) =>
        prev ? prev.filter((f) => f.path !== path) : null
      );
      setSyncMessage(`Resolved ${path} with ${side}. Sync again when ready.`);
    } catch (e) {
      setError(formatGitError(e));
    } finally {
      setSyncing(false);
    }
  }

  async function handleAbortSync() {
    if (!activeSource || activeSource.kind !== "git") return;
    setSyncing(true);
    try {
      await abortSyncGarden(activeSource.id);
      setConflictFiles(null);
      setSyncMessage(
        "Sync aborted — PR closed and working branch reset. Pack kept in memory."
      );
      refreshGitSources();
      const g = await activeSource.loadGarden();
      clearSessionGraphOverrides(g.nodes.map((n) => n.id));
      setGarden(g);
    } catch (e) {
      setError(formatGitError(e));
    } finally {
      setSyncing(false);
    }
  }

  if (!mounted) return null;

  const tabBtn =
    "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors shrink-0";
  const tabIdle =
    "text-text-muted hover:text-text-primary hover:bg-bg-surface-hover";
  const tabActive = "text-text-primary bg-bg-surface-hover";

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70"
      style={fadeStyle}
      role="dialog"
      aria-modal="true"
      aria-hidden={!open}
      aria-label="System packs gallery"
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
          <div className="min-w-0 flex-1">
            <h2 className="text-text-primary text-base font-medium">
              System packs gallery
            </h2>
            <div
              className="flex items-center gap-1 mt-2 min-w-0 overflow-x-auto"
              role="tablist"
              aria-label="Garden sources"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === SAMPLES_GARDEN_ID}
                id="garden-tab-samples"
                className={`${tabBtn} ${
                  activeTab === SAMPLES_GARDEN_ID ? tabActive : tabIdle
                }`}
                onClick={() => setActiveTab(SAMPLES_GARDEN_ID)}
              >
                {samplesSource.label}
              </button>
              {gitSources.map((src) => {
                const owes = currentUserOwesAttestation(src.id);
                const building =
                  getTeamReviewView(src.id).coordination.open?.status ===
                  "building";
                return (
                <button
                  key={src.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === src.id}
                  id={`garden-tab-${src.id}`}
                  className={`${tabBtn} ${
                    activeTab === src.id ? tabActive : tabIdle
                  } ${owes ? "text-status-ready" : ""}`}
                  style={
                    owes && building ? { opacity: tabBreath } : undefined
                  }
                  onClick={() => setActiveTab(src.id)}
                >
                  {src.label}
                </button>
                );
              })}
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === ADD_GARDEN_TAB_ID}
                aria-label="Add garden"
                title="Add garden"
                id="garden-tab-add"
                className={`${tabBtn} inline-flex items-center justify-center size-8 !px-0 ${
                  activeTab === ADD_GARDEN_TAB_ID ? tabActive : tabIdle
                }`}
                onClick={() => {
                  setConnectError(null);
                  setActiveTab(ADD_GARDEN_TAB_ID);
                }}
              >
                <PlusIcon size={16} />
              </button>
            </div>
            {showSamplesBoard && (
              <div className="flex items-center gap-2 mt-2 min-w-0">
                <OwnerHighlightDropdown
                  owners={owners}
                  selected={selectedSet}
                  onToggle={handleToggleOwner}
                />
                <p className="text-text-muted text-xs truncate">
                  {showDraftHint
                    ? "Session drafts (◇) appear until refresh · click a pack to open"
                    : "Click on a pack to open it"}
                </p>
              </div>
            )}
            {showAddCard && (
              <p className="text-text-muted text-xs mt-2 truncate">
                Paste a GitHub PAT and connect an existing package repo
              </p>
            )}
            {showGitBoard && activeSource && (
              <div className="flex items-center gap-2 mt-2 min-w-0">
                <OwnerHighlightDropdown
                  owners={owners}
                  selected={selectedSet}
                  onToggle={handleToggleOwner}
                />
                <div className="flex-1" />
                <button
                  type="button"
                  disabled={syncing || syncClosed}
                  onClick={() => {
                    if (syncClosed) return;
                    void runSyncForActiveGit();
                  }}
                  className="shrink-0 px-2 py-1 rounded-md text-xs text-text-primary bg-white/10 hover:bg-white/15 disabled:opacity-50"
                  title={
                    syncClosed
                      ? SYNC_WAIT_HOVER
                      : "Squash-merge working branch onto default"
                  }
                >
                  {syncing ? "Syncing…" : "Sync"}
                </button>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={handleDisconnectActiveGit}
                  className="shrink-0 px-2 py-1 rounded-md text-xs text-text-muted hover:text-text-primary hover:bg-bg-surface-hover disabled:opacity-50"
                  title="Disconnect this garden"
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            aria-label="Close system packs gallery"
            className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover shrink-0"
          >
            <CloseIcon size={22} />
          </button>
        </div>

        <div
          className="relative flex-1 min-h-0 p-3 flex flex-col"
          role="tabpanel"
          aria-labelledby={
            showAddCard
              ? "garden-tab-add"
              : activeSource
                ? `garden-tab-${activeSource.id}`
                : "garden-tab-samples"
          }
        >
          {showAddCard && (
            <AddGardenConnectCard
              enabled
              busy={connecting}
              error={connectError}
              onConnect={handleConnect}
              emptyRepo={
                emptyRepo ? { owner: emptyRepo.owner, repo: emptyRepo.repo } : null
              }
              onInitializeEmptyRepo={handleInitializeEmptyRepo}
            />
          )}

          {showBoard && (
            <>
              {loading && (
                <p className="text-text-muted text-sm px-2 py-4">Loading pack</p>
              )}
              {error && !garden && (
                <p className="text-red-400 text-sm px-2 py-4 whitespace-pre-wrap">
                  {error}
                </p>
              )}
              {error && garden && (
                <p className="text-red-400 text-sm px-2 pb-2 whitespace-pre-wrap shrink-0">
                  {error}
                </p>
              )}
              {teamAccepting && (
                <p className="text-text-primary text-sm px-2 pb-2 shrink-0 whitespace-pre-wrap">
                  {teamRealizeStatus || TEAM_ACCEPT_LINE}
                </p>
              )}
              {offerVisible && !teamAccepting && (
                <p className="text-text-primary text-sm px-2 pb-2 shrink-0">
                  {TEAM_OFFER_LINE}
                </p>
              )}
              {showGitBoard && syncMessage && (
                <p className="text-text-muted text-xs px-2 pb-2 whitespace-pre-wrap shrink-0">
                  {syncMessage}
                </p>
              )}
              {showGitBoard && conflictFiles && conflictFiles.length > 0 && (
                <ConflictResolvePanel
                  files={conflictFiles}
                  busy={syncing}
                  onChoose={handleConflictChoose}
                  onAbort={handleAbortSync}
                  onRetrySync={runSyncForActiveGit}
                />
              )}
              {!loading && showGitBoard && mergedGarden?.nodes.length === 0 && (
                <p className="text-text-muted text-sm px-2 py-4 shrink-0">
                  No volumes yet. Use + in the sidebar to propose one, then Sync.
                </p>
              )}
              {!loading && mergedGarden && (
                <div className="flex-1 min-h-0">
                  <GardenTopBoard
                    garden={mergedGarden}
                    focusOsnId={focusOsnId}
                    realizing={
                      (realizing && showSamplesBoard) ||
                      Boolean(showGitBoard && teamAccepting) ||
                      Boolean(
                        showGitBoard &&
                          teamRealizeGardenId &&
                          activeSource?.id === teamRealizeGardenId
                      ) ||
                      Boolean(
                        showGitBoard && openReview?.status === "building"
                      )
                    }
                    realizeVolumeRootId={
                      showSamplesBoard
                        ? realizeVolumeRootId
                        : teamAcceptVolumeRootId ||
                          teamRealizeVolumeRootId ||
                          (openReview?.status === "building"
                            ? openReview.volumeRoot
                            : null)
                    }
                    reviewHoldVolumeRootId={
                      showGitBoard && openReview?.status === "review"
                        ? openReview.volumeRoot
                        : null
                    }
                    selectedOwners={selectedSet}
                    gardenId={activeSource?.id || SAMPLES_GARDEN_ID}
                    onGraphEdited={showGitBoard ? handleGraphEdited : undefined}
                    onBeginEdit={
                      showGitBoard && activeSource
                        ? async () => {
                            const began = await beginEditSession(activeSource.id);
                            if (!began.ok) {
                              setError(began.message);
                              return false;
                            }
                            return true;
                          }
                        : undefined
                    }
                    canEditOsn={
                      showGitBoard
                        ? (osnId) =>
                            canMutateOsn(
                              mergedGarden?.nodes.find((n) => n.id === osnId),
                              me,
                              true
                            )
                        : undefined
                    }
                    onOpen={async (selection) => {
                      setError(null);
                      const acceptingOffer = Boolean(
                        offerVisible &&
                          showGitBoard &&
                          activeSource &&
                          onTeamRealize
                      );
                      if (acceptingOffer) {
                        setTeamAccepting(true);
                        setTeamAcceptVolumeRootId(selection.volumeRootId);
                      } else {
                        setOpening(true);
                      }
                      try {
                        if (acceptingOffer && activeSource && onTeamRealize) {
                          await onTeamRealize(
                            activeSource.id,
                            selection.volumeRootId
                          );
                          return;
                        }
                        await onOpenVolume(selection);
                      } catch (e) {
                        setError(
                          showGitBoard
                            ? formatGitError(e)
                            : formatStoreError(e)
                        );
                      } finally {
                        setOpening(false);
                        setTeamAccepting(false);
                        setTeamAcceptVolumeRootId(null);
                      }
                    }}
                  />
                </div>
              )}
              {opening && !teamAccepting && (
                <p className="absolute bottom-4 left-6 text-text-muted text-sm">
                  Opening pack
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
