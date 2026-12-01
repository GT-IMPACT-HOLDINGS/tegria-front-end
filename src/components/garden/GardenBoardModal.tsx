import { useEffect, useMemo, useState } from "react";
import { CloseIcon } from "../icons";
import {
  formatStoreError,
  getGarden,
  type StoreGarden,
} from "../../lib/osngStoreClient";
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
  mergeSessionIntoGarden,
  subscribeSessionGraph,
} from "../../lib/sessionGraphEdits";
import { useModalPresence } from "../../lib/useModalPresence";
import { usePlayfieldPanelBox } from "../../lib/usePlayfieldPanelBox";
import { GardenTopBoard, type GardenOpenSelection } from "./GardenTopBoard";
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
}

export function GardenBoardModal({
  open,
  onClose,
  onOpenVolume,
  focusOsnId,
  realizing = false,
  realizeVolumeRootId = null,
}: GardenBoardModalProps) {
  const [garden, setGarden] = useState<StoreGarden | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [selectedOwners, setSelectedOwners] = useState<string[]>(() =>
    getSessionSelectedOwners()
  );
  const [graphEpoch, setGraphEpoch] = useState(0);
  const { mounted, style: fadeStyle } = useModalPresence(open);
  const panelBox = usePlayfieldPanelBox(mounted);

  useEffect(() => {
    const bump = () => setGraphEpoch((n) => n + 1);
    const offGraph = subscribeSessionGraph(bump);
    const offDrafts = subscribeSessionDrafts(bump);
    return () => {
      offGraph();
      offDrafts();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getGarden()
      .then((g) => {
        if (!cancelled) setGarden(g);
      })
      .catch((e) => {
        if (!cancelled) setError(formatStoreError(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Rehydrate from session when reopening (in case another path mutated it).
    setSelectedOwners(getSessionSelectedOwners());
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Link pick mode handles Esc first (cancel rubber-band).
      if (isGardenLinkPickActive()) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const mergedGarden = useMemo(
    () => (garden ? mergeSessionIntoGarden(garden) : null),
    // graphEpoch forces re-merge after session link edits / drafts
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [garden, graphEpoch]
  );
  const owners = useMemo(
    () => ownersFromGarden(mergedGarden),
    [mergedGarden]
  );
  const selectedSet = useMemo(() => new Set(selectedOwners), [selectedOwners]);
  const showDraftHint = useMemo(
    () =>
      Boolean(garden && hasSessionDraftsNotInStore(garden.nodes || [])),
    [garden, graphEpoch]
  );

  function handleToggleOwner(owner: string) {
    const next = toggleSessionSelectedOwner(owner);
    setSessionSelectedOwners(next);
    setSelectedOwners(next);
  }

  if (!mounted) return null;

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
          <div className="min-w-0">
            <h2 className="text-text-primary text-base font-medium">
              System packs gallery
            </h2>
            <div className="flex items-center gap-2 mt-0.5 min-w-0">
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

        <div className="relative flex-1 min-h-0 p-3 flex flex-col">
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
          {!loading && mergedGarden && (
            <div className="flex-1 min-h-0">
              <GardenTopBoard
                garden={mergedGarden}
                focusOsnId={focusOsnId}
                realizing={realizing}
                realizeVolumeRootId={realizeVolumeRootId}
                selectedOwners={selectedSet}
                onOpen={async (selection) => {
                  setOpening(true);
                  setError(null);
                  try {
                    await onOpenVolume(selection);
                  } catch (e) {
                    setError(formatStoreError(e));
                  } finally {
                    setOpening(false);
                  }
                }}
              />
            </div>
          )}
          {opening && (
            <p className="absolute bottom-4 left-6 text-text-muted text-sm">
              Opening pack
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
