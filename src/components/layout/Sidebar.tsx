import {
  EvidenceMarkIcon,
  FolderIcon,
  PlayIcon,
  PlusIcon,
  ReverseEngineerIcon,
} from "../icons";
import { StatusIndicator } from "../ui/StatusIndicator";
import type { TreeItem } from "../../data/pages";

interface SidebarProps {
  treeData: TreeItem[];
  activeItemId: string;
  onItemClick: (id: string) => void;
  onAnchorClick: (pageId: string, anchorId: string) => void;
  onCreateVolume?: () => void;
  onOpenLibrary?: () => void;
  onRealize?: () => void;
  onReverseEngineer?: () => void;
  canRealize?: boolean;
  realizing?: boolean;
  reverseEngineering?: boolean;
  busy?: boolean;
  volumeMark?: "hidden" | "pending" | "approved";
  volumeRootId?: string | null;
  /** Ownership gate: false mutes the OSN label (owned by someone else). */
  canEditOsn?: (osnId: string) => boolean;
  /** Team attestation marks beside the owner name. */
  teamMarkForOsn?: (osnId: string) => "pending" | "approved" | "rejected" | null;
}

export function Sidebar({
  treeData,
  activeItemId,
  onItemClick,
  onAnchorClick,
  onCreateVolume,
  onOpenLibrary,
  onRealize,
  onReverseEngineer,
  canRealize = false,
  realizing = false,
  reverseEngineering = false,
  busy = false,
  volumeMark = "hidden",
  volumeRootId = null,
  canEditOsn,
  teamMarkForOsn,
}: SidebarProps) {
  const actionsDisabled = busy || realizing || reverseEngineering;

  function handleClick(item: TreeItem) {
    if (item.type === "file") {
      const parentId = item.parentId ?? "";
      onAnchorClick(parentId, item.id);
    } else {
      onItemClick(item.id);
    }
  }

  return (
    <aside className="w-[var(--sidebar-width)] h-full flex flex-col">
      <div className="flex items-center justify-between px-4 py-5 h-20">
        <button
          type="button"
          onClick={() => onOpenLibrary?.()}
          title="Open volumes library"
          aria-label="Open volumes library"
          className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover"
        >
          <FolderIcon size={24} />
        </button>
        <div className="flex items-center gap-1">
          {canRealize ? (
            <button
              type="button"
              onClick={() => {
                if (!realizing) onRealize?.();
              }}
              title={realizing ? "Realization in progress" : "Realize"}
              aria-label="Realize"
              aria-busy={realizing}
              className={`flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover ${
                realizing ? "opacity-50 cursor-default" : ""
              }`}
            >
              <PlayIcon size={22} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              if (!actionsDisabled) onReverseEngineer?.();
            }}
            title={
              reverseEngineering
                ? "Reverse-engineering in progress"
                : "Reverse-engineer a codebase zip into an OSNG draft"
            }
            aria-label="Reverse-engineer codebase zip"
            aria-busy={reverseEngineering}
            disabled={actionsDisabled}
            className={`flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover ${
              actionsDisabled ? "opacity-50 cursor-default" : ""
            }`}
          >
            <ReverseEngineerIcon size={22} />
          </button>
          <button
            type="button"
            onClick={() => onCreateVolume?.()}
            title="create a new volume"
            aria-label="create a new volume"
            className="flex items-center justify-center size-10 rounded-lg text-text-white hover:bg-bg-surface-hover hover:text-text-primary"
          >
            <PlusIcon size={24} />
          </button>
        </div>
      </div>

      <nav className="flex flex-col overflow-y-auto relative">
        {treeData.length === 0 ? (
          <p className="px-4 py-3 text-text-muted text-sm">
            Open the library or create a volume
          </p>
        ) : null}
        {treeData.map((item, index) => {
          const hasChildrenBelow = treeData
            .slice(index + 1)
            .some((next) => next.parentId === item.id);
          const isActive = item.id === activeItemId;

          if (item.type === "file") {
            return (
              <div
                key={item.id}
                onClick={() => handleClick(item)}
                className="h-8 flex items-center overflow-hidden relative cursor-pointer hover:bg-bg-surface-hover"
                style={{ paddingLeft: 69 }}
              >
                <div
                  className="absolute top-1/2 h-px bg-border-tree"
                  style={{
                    left: item.depth === 2 ? 53 : 28,
                    width: item.depth === 2 ? 12 : 37,
                  }}
                />
                <div
                  className="absolute bg-border-tree"
                  style={{
                    left: item.depth === 2 ? 53 : 28,
                    top: 0,
                    width: 1,
                    height: isLastChild(treeData, index, item.depth)
                      ? "50%"
                      : "100%",
                  }}
                />
                <span className="text-text-muted text-sm">{item.label}</span>
              </div>
            );
          }

          const isTask = item.type === "task";
          const paddingLeft = isTask ? 45 : 20;
          const showVolumeMark =
            volumeMark !== "hidden" &&
            volumeRootId != null &&
            item.id === volumeRootId &&
            item.depth === 0;

          return (
            <div
              key={item.id}
              onClick={() => handleClick(item)}
              className={`h-12 flex items-center gap-2 overflow-hidden relative cursor-pointer hover:bg-bg-surface-hover ${
                isActive ? "bg-bg-active" : ""
              }`}
              style={{ paddingLeft }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") handleClick(item);
              }}
            >
              {isActive && (
                <div className="absolute left-0 top-[7px] bottom-[7px] w-[3px] rounded-r-sm bg-status-ready" />
              )}

              {item.depth > 0 && (
                <div
                  className="absolute bg-border-tree"
                  style={{
                    left: item.depth === 1 ? 28 : 53,
                    top: 0,
                    width: 1,
                    height: isLastChild(treeData, index, item.depth)
                      ? "50%"
                      : "100%",
                  }}
                />
              )}

              {isTask && (
                <div
                  className="absolute top-1/2 h-px bg-border-tree"
                  style={{ left: 28, width: 13 }}
                />
              )}

              {hasChildrenBelow && (
                <div
                  className="absolute bg-border-tree"
                  style={{
                    left: isTask ? 53 : 28,
                    top: "50%",
                    width: 1,
                    bottom: 0,
                  }}
                />
              )}

              <StatusIndicator status={item.status ?? "draft"} size={16} />
              <span
                className={`font-medium text-sm flex-1 truncate ${
                  canEditOsn && !canEditOsn(item.id)
                    ? "text-text-muted"
                    : "text-text-white"
                }`}
              >
                {item.label}
                {item.ownerLogin ? (
                  <span
                    className="ml-2 text-text-muted font-normal text-xs"
                    title={`Owned by ${item.ownerLogin}`}
                  >
                    {item.ownerLogin}
                  </span>
                ) : null}
                {(() => {
                  const teamMark = teamMarkForOsn?.(item.id) || null;
                  if (!teamMark) return null;
                  return (
                    <span className="ml-1 inline-flex align-middle" title={teamMark}>
                      <EvidenceMarkIcon mark={teamMark} size={12} />
                    </span>
                  );
                })()}
              </span>
              {showVolumeMark ? (
                <span className="mr-3 shrink-0" title="Volume approval">
                  <EvidenceMarkIcon
                    mark={volumeMark === "approved" ? "approved" : "pending"}
                    size={14}
                  />
                </span>
              ) : null}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}

function isLastChild(
  items: TreeItem[],
  currentIndex: number,
  depth: number
): boolean {
  for (let i = currentIndex + 1; i < items.length; i++) {
    if (items[i].depth < depth) return true;
    if (items[i].depth === depth) return false;
  }
  return true;
}
