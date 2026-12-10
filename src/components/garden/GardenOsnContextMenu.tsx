export type GardenContextAction =
  | "attach_native"
  | "detach_native"
  | "attach_standard"
  | "detach_standard";

interface GardenOsnContextMenuProps {
  x: number;
  y: number;
  osnTitle: string;
  hasNativeParent: boolean;
  hasStandardAncestors: boolean;
  onAction: (action: GardenContextAction) => void;
  onClose: () => void;
}

export function GardenOsnContextMenu({
  x,
  y,
  osnTitle,
  hasNativeParent,
  hasStandardAncestors,
  onAction,
  onClose,
}: GardenOsnContextMenuProps) {
  return (
    <>
      <div className="fixed inset-0 z-[60]" onMouseDown={onClose} aria-hidden />
      <div
        role="menu"
        className="fixed z-[61] min-w-[220px] rounded-lg border border-white/10 bg-bg-primary shadow-xl py-1 text-sm"
        style={{ left: x, top: y }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-3 py-1.5 text-xs text-text-muted truncate border-b border-white/5 mb-1">
          {osnTitle}
        </div>
        {!hasNativeParent ? (
          <button
            type="button"
            role="menuitem"
            className="w-full text-left px-3 py-1.5 text-text-primary hover:bg-bg-surface-hover"
            onClick={() => onAction("attach_native")}
          >
            Link to native parent…
          </button>
        ) : (
          <button
            type="button"
            role="menuitem"
            className="w-full text-left px-3 py-1.5 text-text-primary hover:bg-bg-surface-hover"
            onClick={() => onAction("detach_native")}
          >
            Detach native ancestor
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="w-full text-left px-3 py-1.5 text-text-primary hover:bg-bg-surface-hover"
          onClick={() => onAction("attach_standard")}
        >
          Cite standard ancestor…
        </button>
        {hasStandardAncestors ? (
          <button
            type="button"
            role="menuitem"
            className="w-full text-left px-3 py-1.5 text-text-primary hover:bg-bg-surface-hover"
            onClick={() => onAction("detach_standard")}
          >
            Detach standard ancestor…
          </button>
        ) : null}
      </div>
    </>
  );
}
