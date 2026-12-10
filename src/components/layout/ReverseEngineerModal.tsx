import { useEffect, useRef, useState } from "react";
import { CloseIcon } from "../icons";
import { REVERSE_ENGINEER_OWNER_POOL } from "../../lib/reverseEngineerOwners";

export type ReverseEngineerSubmit = {
  file: File;
  owners: string[];
};

interface ReverseEngineerModalProps {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (payload: ReverseEngineerSubmit) => void;
}

export function ReverseEngineerModal({
  open,
  busy = false,
  onClose,
  onSubmit,
}: ReverseEngineerModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const zipInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setSelected(new Set());
    if (zipInputRef.current) zipInputRef.current.value = "";
  }, [open]);

  if (!open) return null;

  function toggleOwner(owner: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(owner)) next.delete(owner);
      else next.add(owner);
      return next;
    });
  }

  function handleZipPicked(fileList: FileList | null) {
    const picked = fileList && fileList[0];
    setFile(picked || null);
  }

  function handleSubmit() {
    if (!file || busy) return;
    const owners = REVERSE_ENGINEER_OWNER_POOL.filter((o) =>
      selected.has(o.owner)
    ).map((o) => o.owner);
    onSubmit({ file, owners });
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Intent Reconstruction"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-xl bg-bg-primary border border-white/10 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-white/10">
          <h2 className="text-text-primary text-base font-medium min-w-0">
            Intent Reconstruction
          </h2>
          <button
            type="button"
            onClick={() => {
              if (!busy) onClose();
            }}
            title="Close"
            aria-label="Close Intent Reconstruction dialog"
            disabled={busy}
            className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover shrink-0 disabled:opacity-50"
          >
            <CloseIcon size={22} />
          </button>
        </div>

        <div className="px-5 py-4 flex flex-col gap-4">
          <div>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              disabled={busy}
              onChange={(e) => handleZipPicked(e.target.files)}
              className="sr-only"
              tabIndex={-1}
            />
            <div className="flex items-center gap-3 min-w-0">
              <label className="w-24 text-text-muted text-xs shrink-0">
                Code
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => zipInputRef.current?.click()}
                className="shrink-0 rounded-md bg-bg-surface-hover px-3 py-1.5 text-xs text-text-primary hover:bg-white/10 disabled:opacity-50"
              >
                Browse…
              </button>
              {file ? (
                <p className="text-text-muted text-xs truncate min-w-0">
                  {file.name}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-3 min-w-0">
            <label className="w-24 text-text-muted text-xs shrink-0">
              Documents
            </label>
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Coming soon — add documents to enhance intent reconstruction"
              className="shrink-0 rounded-md bg-bg-surface-hover px-3 py-1.5 text-xs text-text-primary opacity-50 cursor-default"
            >
              Add documents…
            </button>
          </div>

          <div className="flex items-start gap-3 min-w-0">
            <span className="w-24 text-text-muted text-xs shrink-0 pt-1.5">
              Owners
            </span>
            <ul className="flex flex-col gap-1.5 min-w-0 flex-1">
              {REVERSE_ENGINEER_OWNER_POOL.map((entry) => {
                const on = selected.has(entry.owner);
                return (
                  <li key={entry.id} className="relative">
                    <label
                      className={`group peer flex items-start gap-2.5 py-1.5 cursor-pointer ${
                        busy ? "opacity-50 cursor-default" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={busy}
                        onChange={() => toggleOwner(entry.owner)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden
                        className={`mt-0.5 size-7 shrink-0 rounded-md bg-bg-surface-hover flex items-center justify-center text-xs text-text-primary ${
                          busy ? "" : "group-hover:bg-white/10"
                        }`}
                      >
                        {on ? "✓" : ""}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-text-primary text-sm">
                          {entry.owner}
                        </span>
                        <span className="block text-text-muted text-xs">
                          {entry.profile}
                        </span>
                      </span>
                    </label>
                    <span
                      role="tooltip"
                      className="pointer-events-none absolute left-full top-1/2 z-30 ml-8 hidden w-72 -translate-y-1/2 rounded-md border border-white/10 bg-bg-surface px-3 py-2 text-xs leading-relaxed text-text-secondary shadow-xl peer-hover:block peer-focus-within:block"
                    >
                      {entry.fullProfile}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        <div className="flex items-center justify-end px-5 py-3 border-t border-white/10">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!file || busy}
            className="px-3 py-1.5 rounded-lg text-xs text-text-primary bg-bg-surface-hover hover:bg-white/10 disabled:opacity-50 disabled:cursor-default"
          >
            Reconstruct Intent
          </button>
        </div>
      </div>
    </div>
  );
}
