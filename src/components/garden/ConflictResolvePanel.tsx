/**
 * Tegria-assisted Sync conflict resolve: pick ours (working) or theirs (default).
 */

import type { SyncConflictFile } from "../../lib/git/syncLand";

interface ConflictResolvePanelProps {
  files: SyncConflictFile[];
  busy?: boolean;
  onChoose: (path: string, side: "ours" | "theirs") => void | Promise<void>;
  onAbort: () => void | Promise<void>;
  onRetrySync: () => void | Promise<void>;
}

export function ConflictResolvePanel({
  files,
  busy = false,
  onChoose,
  onAbort,
  onRetrySync,
}: ConflictResolvePanelProps) {
  return (
    <div className="border border-amber-500/40 bg-amber-500/10 rounded-lg px-3 py-3 mx-2 mb-2 shrink-0">
      <p className="text-amber-200 text-xs font-medium">
        Sync conflicts — choose a side per file, then Sync again
      </p>
      <ul className="mt-2 space-y-2 max-h-40 overflow-auto">
        {files.map((f) => (
          <li
            key={f.path}
            className="flex flex-wrap items-center gap-2 text-xs text-text-secondary"
          >
            <code className="text-text-primary truncate max-w-[40%]">{f.path}</code>
            <button
              type="button"
              disabled={busy || f.ours == null}
              onClick={() => void onChoose(f.path, "ours")}
              className="px-2 py-0.5 rounded bg-bg-surface-hover text-text-primary disabled:opacity-40"
            >
              Ours (working)
            </button>
            <button
              type="button"
              disabled={busy || f.theirs == null}
              onClick={() => void onChoose(f.path, "theirs")}
              className="px-2 py-0.5 rounded bg-bg-surface-hover text-text-primary disabled:opacity-40"
            >
              Theirs (default)
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2 mt-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => void onRetrySync()}
          className="px-2.5 py-1 rounded-md text-xs bg-white/10 text-text-primary hover:bg-white/15 disabled:opacity-50"
        >
          Sync again
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onAbort()}
          className="px-2.5 py-1 rounded-md text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
        >
          Abort Sync
        </button>
      </div>
    </div>
  );
}
