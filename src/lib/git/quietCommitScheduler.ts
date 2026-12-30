/**
 * Session-end quiet commits for Git-bound cockpit packs.
 * Edits stay in browser memory until a deterministic user action
 * (field blur, intentional OSN/page change, Propose/Edit turn, or Sync flush).
 * Writes only the working branch; default branch stays untouched until Sync.
 */

import type { OsngPack } from "../packSession";
import { isGitPackGardenId } from "../packSession";
import { parentsOf, standardsOf, graphForWrite0_4 } from "../osngGraph";
import { effectiveGraph, type NodeGraph } from "../sessionGraphEdits";
import {
  getGardenBinding,
  upsertGardenBinding,
  type GitGardenBinding,
} from "./gardenBindings";
import {
  commitPackageFiles,
  ensureWorkingBranch,
  loadPackageRepo,
  type LoadedPackageRepo,
} from "./githubPackageRepo";
import { getStoredIdentity, getStoredPat } from "./githubPatAuth";
import {
  assertCommitSession,
  editSessionId,
  markSessionWrote,
} from "./teamReviewRuntime";
import {
  buildInventoryManifest,
  defaultOsnYamlFileName,
  effectiveManifestVersion,
  MANIFEST_VERSION_INVENTORY,
  mergePackNodeIntoRaw,
  ownedByOther,
  packageFileUpdatesFromPack,
  serializeManifest,
  serializeOsnYaml,
  type PackageFileUpdate,
  type RawOsn,
} from "./osngPackageCodec";

type Pending = {
  gardenId: string;
  pack: OsngPack;
  sessionId: string | null;
};

/** Latest pack waiting to land; coalesced across rapid session-end events. */
let pending: Pending | null = null;
let chain: Promise<void> = Promise.resolve();
let lastFlushError: unknown = null;

function enqueueFlush(): void {
  chain = chain
    .catch(() => undefined)
    .then(async () => {
      while (pending) {
        const job = pending;
        pending = null;
        await flushQuietCommit(job.gardenId, job.pack, job.sessionId);
      }
    });
  chain = chain.then(
    () => {
      lastFlushError = null;
    },
    (err) => {
      lastFlushError = err;
    }
  );
}

/** In-memory package snapshot per garden (refreshed on load / after commit). */
const snapshots = new Map<string, LoadedPackageRepo>();

export function rememberPackageSnapshot(
  gardenId: string,
  loaded: LoadedPackageRepo
): void {
  snapshots.set(gardenId, loaded);
}

export function getPackageSnapshot(
  gardenId: string
): LoadedPackageRepo | null {
  return snapshots.get(gardenId) ?? null;
}

export function clearPackageSnapshot(gardenId: string): void {
  snapshots.delete(gardenId);
}

function quietCommitMessage(changedIds: string[], upgradedManifest: boolean): string {
  if (!changedIds.length && upgradedManifest) {
    return "tegria: upgrade manifest.json to version 2 inventory";
  }
  const n = changedIds.length;
  const preview = changedIds
    .slice(0, 3)
    .map((id) => id.replace(/\.osn$/i, ""))
    .join(", ");
  const more = n > 3 ? `, +${n - 3}` : "";
  const upgrade = upgradedManifest ? "; upgrade manifest to v2" : "";
  return `tegria: update ${n} OSN file(s) (${preview}${more})${upgrade}`;
}

async function refreshSnapshot(
  token: string,
  binding: GitGardenBinding
): Promise<LoadedPackageRepo> {
  const branch =
    binding.workingBranch || binding.defaultBranch || "main";
  const loaded = await loadPackageRepo(
    token,
    binding.owner,
    binding.repo,
    branch
  );
  rememberPackageSnapshot(binding.id, loaded);
  return loaded;
}

async function flushQuietCommit(
  gardenId: string,
  packIn: OsngPack,
  sessionId: string | null
): Promise<void> {
  if (!isGitPackGardenId(gardenId)) return;
  const token = getStoredPat();
  if (!token) return;

  let binding = getGardenBinding(gardenId);
  if (!binding) return;

  const workingBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch: binding.defaultBranch || "main",
    preferred: binding.workingBranch,
  });
  if (!workingBranch) {
    throw new Error(
      "Cannot quiet-commit: GitHub token cannot create a working branch (403 on createRef)."
    );
  }
  if (binding.workingBranch !== workingBranch) {
    binding = upsertGardenBinding({
      ...binding,
      workingBranch,
    });
  }

  let snap = snapshots.get(gardenId);
  if (!snap || snap.ref !== workingBranch) {
    snap = await refreshSnapshot(token, binding);
  }

  // Links on existing OSNs are owned by the gallery board (committed on edit);
  // the open pack's copy can be stale, so keep the branch graph.
  const branchById = snap.byId;
  const pack: OsngPack = {
    ...packIn,
    nodes: (packIn.nodes || []).map((node) => {
      const raw = branchById.get(String(node.id || "").trim());
      return raw ? { ...node, graph: raw.graph as typeof node.graph } : node;
    }),
  };

  const priorVersion = effectiveManifestVersion(snap.manifest);
  // Ownership backstop: never rewrite OSNs owned by another GitHub account.
  const actorGithubId = getStoredIdentity()?.id ?? null;
  const { updates, changedIds, manifest: nextManifest } =
    packageFileUpdatesFromPack({
      pack,
      manifest: snap.manifest,
      byId: snap.byId,
      fileNameById: snap.fileNameById,
      priorTextByPath: snap.textByPath,
      actorGithubId,
    });
  if (!updates.length) return;

  if (!(await assertCommitSession(gardenId, sessionId))) {
    throw new Error(
      "The editing session expired and the edits were discarded."
    );
  }

  const upgradedManifest =
    priorVersion < MANIFEST_VERSION_INVENTORY &&
    updates.some((u) => u.path === "manifest.json");

  await commitPackageFiles({
    token,
    owner: binding.owner,
    repo: binding.repo,
    branch: workingBranch,
    message: quietCommitMessage(changedIds, upgradedManifest),
    updates,
  });
  if (sessionId) markSessionWrote(gardenId);

  // Apply committed text into the in-memory snapshot so the next diff is clean.
  const nextText = { ...snap.textByPath };
  const nextById = new Map(snap.byId);
  const nextNames = new Map(snap.fileNameById);
  for (const u of updates) {
    nextText[u.path] = u.content;
  }
  for (const node of pack.nodes || []) {
    const id = String(node.id || "").trim();
    if (!id) continue;
    const priorRaw = nextById.get(id);
    if (
      actorGithubId != null &&
      priorRaw &&
      ownedByOther(priorRaw, actorGithubId)
    ) {
      continue;
    }
    const merged = mergePackNodeIntoRaw(priorRaw, node);
    nextById.set(id, merged);
    if (!nextNames.has(id)) nextNames.set(id, defaultOsnYamlFileName(id));
  }
  rememberPackageSnapshot(gardenId, {
    ...snap,
    ref: workingBranch,
    manifest: nextManifest,
    byId: nextById,
    fileNameById: nextNames,
    textByPath: nextText,
  });
}

/**
 * Gallery link edit on a Git garden: write each OSN whose session graph differs
 * from the working branch (descendant YAML + manifest graph mirror).
 * Queued on the same chain as pack quiet commits so Sync waits for it.
 */
export function commitGardenGraphEdits(gardenId: string): Promise<void> {
  const sessionId = editSessionId(gardenId);
  const run = chain
    .catch(() => undefined)
    .then(() => flushGardenGraphEdits(gardenId, sessionId));
  chain = run.catch(() => undefined);
  return run;
}

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function flushGardenGraphEdits(
  gardenId: string,
  sessionId: string | null
): Promise<void> {
  if (!isGitPackGardenId(gardenId)) return;
  const token = getStoredPat();
  if (!token) throw new Error("No GitHub PAT stored.");
  let binding = getGardenBinding(gardenId);
  if (!binding) throw new Error("Garden is not connected.");

  const workingBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch: binding.defaultBranch || "main",
    preferred: binding.workingBranch,
  });
  if (!workingBranch) {
    throw new Error(
      "Cannot save link: GitHub token cannot create a working branch (403 on createRef)."
    );
  }
  if (binding.workingBranch !== workingBranch) {
    binding = upsertGardenBinding({ ...binding, workingBranch });
  }

  let snap = snapshots.get(gardenId);
  if (!snap || snap.ref !== workingBranch) {
    snap = await refreshSnapshot(token, binding);
  }

  const updates: PackageFileUpdate[] = [];
  const changedIds: string[] = [];
  const nextById = new Map(snap.byId);
  // Ownership backstop: link edits on OSNs owned by others are not written.
  const actorGithubId = getStoredIdentity()?.id ?? null;
  for (const [id, raw] of snap.byId) {
    if (actorGithubId != null && ownedByOther(raw, actorGithubId)) continue;
    const graph = effectiveGraph({ id, graph: raw.graph as NodeGraph | null });
    if (
      sameIds(parentsOf(raw), graph.parent_osn_ids) &&
      sameIds(standardsOf(raw), graph.standard_ancestor_osn_ids)
    ) {
      continue;
    }
    const next: RawOsn = { ...raw, graph: graphForWrite0_4(graph) };
    const path = snap.fileNameById.get(id) || defaultOsnYamlFileName(id);
    nextById.set(id, next);
    updates.push({ path, content: serializeOsnYaml(next) });
    changedIds.push(id);
  }
  if (!updates.length) return;

  if (!(await assertCommitSession(gardenId, sessionId))) {
    throw new Error(
      "The editing session expired and the edits were discarded."
    );
  }

  const inventory = buildInventoryManifest(
    snap.manifest,
    nextById,
    snap.fileNameById
  );
  const manifestText = serializeManifest(inventory);
  if (snap.textByPath["manifest.json"] !== manifestText) {
    updates.push({ path: "manifest.json", content: manifestText });
  }

  await commitPackageFiles({
    token,
    owner: binding.owner,
    repo: binding.repo,
    branch: workingBranch,
    message: quietCommitMessage(changedIds, false),
    updates,
  });
  if (sessionId) markSessionWrote(gardenId);

  const nextText = { ...snap.textByPath };
  for (const u of updates) nextText[u.path] = u.content;
  rememberPackageSnapshot(gardenId, {
    ...snap,
    ref: workingBranch,
    manifest: inventory,
    byId: nextById,
    textByPath: nextText,
  });
}

/** Commit v2 manifest upgrade alone when Sync runs with no pack edits pending. */
export async function ensureManifestV2OnBranch(
  gardenId: string
): Promise<void> {
  if (!isGitPackGardenId(gardenId)) return;
  const token = getStoredPat();
  if (!token) return;
  let binding = getGardenBinding(gardenId);
  if (!binding) return;

  const workingBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch: binding.defaultBranch || "main",
    preferred: binding.workingBranch,
  });
  if (!workingBranch) {
    throw new Error(
      "Cannot upgrade manifest: GitHub token cannot create a working branch (403 on createRef)."
    );
  }
  if (binding.workingBranch !== workingBranch) {
    binding = upsertGardenBinding({ ...binding, workingBranch });
  }

  let snap = snapshots.get(gardenId);
  if (!snap || snap.ref !== workingBranch) {
    snap = await refreshSnapshot(token, binding);
  }
  if (effectiveManifestVersion(snap.manifest) >= MANIFEST_VERSION_INVENTORY) {
    // Still refresh inventory mirror if YAML graph drifted vs listed osns.
    const inventory = buildInventoryManifest(
      snap.manifest,
      snap.byId,
      snap.fileNameById
    );
    const text = serializeManifest(inventory);
    if (snap.textByPath["manifest.json"] === text) return;
    await commitPackageFiles({
      token,
      owner: binding.owner,
      repo: binding.repo,
      branch: workingBranch,
      message: "tegria: refresh manifest.json v2 inventory",
      updates: [{ path: "manifest.json", content: text }],
    });
    rememberPackageSnapshot(gardenId, {
      ...snap,
      manifest: inventory,
      textByPath: { ...snap.textByPath, "manifest.json": text },
    });
    return;
  }

  const inventory = buildInventoryManifest(
    snap.manifest,
    snap.byId,
    snap.fileNameById
  );
  const text = serializeManifest(inventory);
  await commitPackageFiles({
    token,
    owner: binding.owner,
    repo: binding.repo,
    branch: workingBranch,
    message: "tegria: upgrade manifest.json to version 2 inventory",
    updates: [{ path: "manifest.json", content: text }],
  });
  rememberPackageSnapshot(gardenId, {
    ...snap,
    manifest: inventory,
    textByPath: { ...snap.textByPath, "manifest.json": text },
  });
}

/**
 * Request a quiet commit now (session-end). Coalesces with any in-flight
 * queue so the latest pack wins. No debounce — timing is the caller's action.
 */
export function requestQuietCommit(
  gardenId: string | null | undefined,
  pack: OsngPack | null | undefined
): void {
  const id = String(gardenId || "").trim();
  if (!isGitPackGardenId(id) || !pack) return;
  pending = { gardenId: id, pack, sessionId: editSessionId(id) };
  enqueueFlush();
}

/** Await any queued / in-flight quiet commit (Sync calls this first). */
export async function flushPendingQuietCommit(): Promise<void> {
  enqueueFlush();
  try {
    await chain;
  } catch (err) {
    lastFlushError = err;
    throw err;
  }
  if (lastFlushError) throw lastFlushError;
}

export type { PackageFileUpdate };
