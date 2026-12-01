import { useEffect, useRef, useState } from "react";
import { colorForOwner, rgbCss } from "../../lib/ownerHighlight";

interface OwnerHighlightDropdownProps {
  owners: string[];
  selected: Set<string>;
  onToggle: (owner: string) => void;
}

export function OwnerHighlightDropdown({
  owners,
  selected,
  onToggle,
}: OwnerHighlightDropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const count = selected.size;
  const label =
    count === 0
      ? "Owners"
      : count === 1
        ? [...selected][0]
        : `${count} owners`;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex items-center gap-2 max-w-[200px] px-0 py-0 rounded-lg border-0 bg-transparent text-text-muted text-xs hover:text-text-primary"
      >
        <span className="truncate">{label}</span>
        <span className="text-text-muted shrink-0" aria-hidden>
          ▾
        </span>
      </button>
      {open ? (
        <ul
          role="listbox"
          aria-multiselectable
          className="absolute left-0 top-full mt-1 z-20 min-w-[180px] max-h-64 overflow-y-auto rounded-lg border border-white/10 bg-bg-primary shadow-xl py-1"
        >
          {owners.length === 0 ? (
            <li className="px-3 py-2 text-text-muted text-xs">No owners</li>
          ) : (
            owners.map((owner) => {
              const on = selected.has(owner);
              const rgb = colorForOwner(owner);
              return (
                <li key={owner} role="option" aria-selected={on}>
                  <button
                    type="button"
                    onClick={() => onToggle(owner)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs text-text-primary hover:bg-bg-surface-hover"
                  >
                    <span
                      className="size-2.5 rounded-full shrink-0 border border-white/20"
                      style={{ background: rgbCss(rgb) }}
                      aria-hidden
                    />
                    <span className="flex-1 truncate">{owner}</span>
                    <span
                      className={`size-3.5 rounded border flex items-center justify-center shrink-0 ${
                        on
                          ? "border-accent-green bg-accent-green-solid text-bg-surface"
                          : "border-white/25"
                      }`}
                      aria-hidden
                    >
                      {on ? "✓" : ""}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      ) : null}
    </div>
  );
}
