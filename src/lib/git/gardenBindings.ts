/**
 * Persist connected Git garden bindings in localStorage.
 */

export type GitGardenBinding = {
  id: string;
  owner: string;
  repo: string;
  label: string;
  defaultBranch: string;
  /** Working branch for quiet commits / Sync cycles (Phase 4+). */
  workingBranch: string | null;
  /** Open PR number during a Sync attempt (Phase 5). */
  openPrNumber: number | null;
};

const STORAGE_KEY = "tegria.git.gardenBindings";

function gardenIdFor(owner: string, repo: string): string {
  return `git:${owner}/${repo}`.toLowerCase();
}

export function makeGitGardenId(owner: string, repo: string): string {
  return gardenIdFor(owner, repo);
}

export function listGardenBindings(): GitGardenBinding[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((row) => normalizeBinding(row))
      .filter((b): b is GitGardenBinding => Boolean(b));
  } catch {
    return [];
  }
}

function normalizeBinding(row: unknown): GitGardenBinding | null {
  if (!row || typeof row !== "object") return null;
  const o = row as Record<string, unknown>;
  const owner = String(o.owner || "").trim();
  const repo = String(o.repo || "").trim();
  if (!owner || !repo) return null;
  const id = String(o.id || gardenIdFor(owner, repo)).trim() || gardenIdFor(owner, repo);
  return {
    id,
    owner,
    repo,
    label: String(o.label || `${owner}/${repo}`).trim() || `${owner}/${repo}`,
    defaultBranch: String(o.defaultBranch || "main").trim() || "main",
    workingBranch:
      o.workingBranch == null || o.workingBranch === ""
        ? null
        : String(o.workingBranch),
    openPrNumber:
      typeof o.openPrNumber === "number" && Number.isFinite(o.openPrNumber)
        ? o.openPrNumber
        : null,
  };
}

function writeAll(bindings: GitGardenBinding[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
}

export function upsertGardenBinding(
  binding: Omit<GitGardenBinding, "id"> & { id?: string }
): GitGardenBinding {
  const id = binding.id || gardenIdFor(binding.owner, binding.repo);
  const next: GitGardenBinding = {
    id,
    owner: binding.owner.trim(),
    repo: binding.repo.trim(),
    label: (binding.label || `${binding.owner}/${binding.repo}`).trim(),
    defaultBranch: (binding.defaultBranch || "main").trim() || "main",
    workingBranch: binding.workingBranch ?? null,
    openPrNumber: binding.openPrNumber ?? null,
  };
  const all = listGardenBindings().filter((b) => b.id !== id);
  all.push(next);
  all.sort((a, b) => a.label.localeCompare(b.label));
  writeAll(all);
  return next;
}

export function removeGardenBinding(id: string): void {
  writeAll(listGardenBindings().filter((b) => b.id !== id));
}

export function getGardenBinding(id: string): GitGardenBinding | null {
  return listGardenBindings().find((b) => b.id === id) ?? null;
}

export function parseOwnerRepo(input: string): { owner: string; repo: string } {
  const raw = input.trim().replace(/^https?:\/\/github\.com\//i, "");
  const cleaned = raw.replace(/\.git$/i, "").replace(/\/+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error('Repository must look like "owner/repo".');
  }
  const owner = parts[0];
  const repo = parts[1];
  if (!owner || !repo) {
    throw new Error('Repository must look like "owner/repo".');
  }
  return { owner, repo };
}
