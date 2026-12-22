/**
 * Connect card for the gallery “+” tab: paste PAT + owner/repo.
 */

import { useEffect, useState } from "react";
import { getStoredPat } from "../../lib/git/githubPatAuth";

export type AddGardenConnectPayload = {
  token: string;
  ownerRepo: string;
};

interface AddGardenConnectCardProps {
  enabled?: boolean;
  busy?: boolean;
  error?: string | null;
  onConnect: (payload: AddGardenConnectPayload) => void | Promise<void>;
  /** Set when the last Connect hit a repo with no commits yet. */
  emptyRepo?: { owner: string; repo: string } | null;
  onInitializeEmptyRepo?: (title: string) => void | Promise<void>;
}

export function AddGardenConnectCard({
  enabled = true,
  busy = false,
  error = null,
  onConnect,
  emptyRepo = null,
  onInitializeEmptyRepo,
}: AddGardenConnectCardProps) {
  const [token, setToken] = useState("");
  const [ownerRepo, setOwnerRepo] = useState("");
  const [hasStored, setHasStored] = useState(false);
  const [initTitle, setInitTitle] = useState("");

  useEffect(() => {
    setInitTitle(emptyRepo?.repo ?? "");
  }, [emptyRepo?.owner, emptyRepo?.repo]);

  useEffect(() => {
    const stored = getStoredPat();
    setHasStored(Boolean(stored));
    if (stored) setToken("");
  }, []);

  const canSubmit =
    enabled &&
    !busy &&
    ownerRepo.trim().length > 0 &&
    (token.trim().length > 0 || hasStored);

  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-white/10 bg-bg-surface/40 px-5 py-6">
        <h3 className="text-text-primary text-sm font-medium">Add garden</h3>
        <p className="text-text-muted text-xs mt-2 leading-relaxed">
          Connect a GitHub package repo (
          <code className="text-text-secondary">manifest.json</code> +{" "}
          <code className="text-text-secondary">*.osn.yaml</code> at the root),
          or an empty repo to initialize. Use a fine-scoped personal access
          token with Contents access (write to initialize or commit).
          Org repos may reject tokens whose lifetime is longer than 366 days.
        </p>

        <label className="block mt-5">
          <span className="text-text-muted text-xs">
            GitHub personal access token
            {hasStored && !token.trim() ? " (saved — leave blank to reuse)" : ""}
          </span>
          <input
            type="password"
            disabled={!enabled || busy}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={
              hasStored ? "•••••••• (saved token)" : "ghp_… or github_pat_…"
            }
            autoComplete="off"
            className="mt-1.5 w-full rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary placeholder:text-text-muted/60 disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </label>

        <label className="block mt-4">
          <span className="text-text-muted text-xs">Repository</span>
          <input
            type="text"
            disabled={!enabled || busy}
            value={ownerRepo}
            onChange={(e) => setOwnerRepo(e.target.value)}
            placeholder="owner/repo"
            autoComplete="off"
            className="mt-1.5 w-full rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary placeholder:text-text-muted/60 disabled:opacity-50 disabled:cursor-not-allowed"
            onKeyDown={(e) => {
              if (e.key === "Enter" && canSubmit) {
                void onConnect({
                  token: token.trim() || getStoredPat() || "",
                  ownerRepo: ownerRepo.trim(),
                });
              }
            }}
          />
        </label>

        {error && (
          <p className="mt-3 text-red-400 text-xs whitespace-pre-wrap">{error}</p>
        )}

        {emptyRepo && onInitializeEmptyRepo && (
          <div className="mt-4 rounded-lg border border-white/10 bg-bg-primary/60 px-3 py-3">
            <p className="text-text-muted text-xs leading-relaxed">
              Initialize{" "}
              <code className="text-text-secondary">
                {emptyRepo.owner}/{emptyRepo.repo}
              </code>{" "}
              as an empty OSNG garden: one commit adding{" "}
              <code className="text-text-secondary">manifest.json</code> on the
              default branch.
            </p>
            <label className="block mt-3">
              <span className="text-text-muted text-xs">Garden title</span>
              <input
                type="text"
                disabled={busy}
                value={initTitle}
                onChange={(e) => setInitTitle(e.target.value)}
                autoComplete="off"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onInitializeEmptyRepo(initTitle)}
              className="mt-3 w-full rounded-lg border border-white/15 bg-bg-surface-hover/40 px-3 py-2 text-sm text-text-primary disabled:opacity-50 disabled:cursor-not-allowed hover:bg-bg-surface-hover"
            >
              {busy ? "Initializing…" : "Initialize as OSNG garden"}
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={!canSubmit}
          onClick={() =>
            void onConnect({
              token: token.trim() || getStoredPat() || "",
              ownerRepo: ownerRepo.trim(),
            })
          }
          className="mt-5 w-full rounded-lg border border-white/15 bg-bg-surface-hover/40 px-3 py-2 text-sm text-text-primary disabled:opacity-50 disabled:cursor-not-allowed hover:bg-bg-surface-hover"
        >
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    </div>
  );
}
