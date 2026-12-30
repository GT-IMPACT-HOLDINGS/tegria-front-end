/**
 * Sync must-land with manifest as cache:
 * flush quiet commits → replay the working branch's changes onto the current
 * default tip → rebuild manifest.json from the resulting *.osn.yaml set →
 * land as a compare-and-swap (fast-forward the default branch; temporary
 * squash PR when the branch is protected) → retry from a fresh tip if another
 * writer landed first → rotate the working branch.
 *
 * Only real same-path changes on both sides surface as conflicts for
 * Tegria-assisted resolve; manifest.json is never merged, only recomputed.
 * Abort closes any PR and deletes the working branch (pack kept in memory).
 */

import type { StorePackageManifest } from "../osngStoreClient";
import {
  getGardenBinding,
  upsertGardenBinding,
  type GitGardenBinding,
} from "./gardenBindings";
import {
  branchExists,
  closePullRequest,
  commitPackageFiles,
  commitTreeOnParent,
  compareRefsDetailed,
  createOctokit,
  createSyncPullRequest,
  deleteBranch,
  ensureWorkingBranch,
  forceUpdateWorkingBranch,
  getBranchHead,
  getPullMergeability,
  listPullConflictFiles,
  loadPackageRepo,
  readFileAtRef,
  readPackageRootFiles,
  tryFastForwardBranch,
  trySquashMergePullRequest,
  type TreeEntryUpdate,
} from "./githubPackageRepo";
import { getStoredPat } from "./githubPatAuth";
import {
  buildGardenFromPackageRoot,
  isOsnYamlFilename,
  PackageCodecError,
  parseManifest,
  rebuildManifestFromYaml,
  type PackageRootFiles,
} from "./osngPackageCodec";
import {
  ensureManifestV2OnBranch,
  flushPendingQuietCommit,
  rememberPackageSnapshot,
} from "./quietCommitScheduler";
import {
  assertSyncLeaseAlive,
  catchUpToRealizedCommit,
  getTeamReviewView,
  refreshTeamReviewNow,
  withSyncLease,
} from "./teamReviewRuntime";

export type SyncConflictFile = {
  path: string;
  ours: string | null;
  theirs: string | null;
};

export type SyncLandResult =
  | { status: "landed"; workingBranch: string; defaultBranch: string }
  | {
      status: "conflict";
      pullNumber: number | null;
      workingBranch: string;
      defaultBranch: string;
      files: SyncConflictFile[];
      message: string;
    }
  | { status: "blocked"; pullNumber: number | null; message: string }
  /** Default branch fails the OSN ↔ manifest integrity check; Sync is paused. */
  | { status: "drift"; message: string }
  | { status: "noop"; message: string; pulled: boolean };

const MANIFEST_PATH = "manifest.json";
/** Replays before giving up when other writers keep landing first. */
const MAX_LAND_ATTEMPTS = 4;
const CONFLICT_MESSAGE =
  "Sync hit merge conflicts. Resolve in Tegria (ours/theirs), then Sync again.";

/**
 * Paths whose conflict the user already resolved onto the working branch;
 * the next replay takes the working-branch body without re-flagging them.
 * In-memory only — after a refresh the conflict is shown again.
 */
const resolvedConflictPaths = new Map<string, Set<string>>();

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isMergeabilityPending(m: {
  mergeable: boolean | null;
  mergeableState: string;
}): boolean {
  const state = (m.mergeableState || "").toLowerCase();
  return m.mergeable === null || state === "unknown" || state === "";
}

function isRootOsnYaml(path: string): boolean {
  return !path.includes("/") && isOsnYamlFilename(path);
}

function driftMessage(defaultBranch: string, problem: string, landed: boolean): string {
  const lead = landed
    ? `Sync landed, but ${defaultBranch} now fails the OSN ↔ manifest integrity check (a change made outside Tegria merged alongside it).`
    : `Integrity alarm: ${defaultBranch} fails the OSN ↔ manifest integrity check — OSN files or manifest.json were changed outside Tegria.`;
  return `${lead}\n${problem}\nSync is paused. Roll back the external change on GitHub, then Sync again.`;
}

/** Same check as garden load; `null` when the package at that tip is consistent. */
function integrityProblem(files: PackageRootFiles): string | null {
  try {
    buildGardenFromPackageRoot(files);
    return null;
  } catch (e) {
    if (e instanceof PackageCodecError) return e.message;
    throw e;
  }
}

type RepoRef = { token: string; owner: string; repo: string };

async function readPackageAt(repo: RepoRef, ref: string): Promise<PackageRootFiles | string> {
  try {
    return await readPackageRootFiles(
      createOctokit(repo.token),
      repo.owner,
      repo.repo,
      ref
    );
  } catch (e) {
    if (e instanceof PackageCodecError) return e.message;
    throw e;
  }
}

async function loadConflictFiles(
  ref: RepoRef & { paths: string[]; oursRef: string; theirsRef: string }
): Promise<SyncConflictFile[]> {
  return Promise.all(
    ref.paths.map(async (path) => {
      const [ours, theirs] = await Promise.all([
        readFileAtRef({ ...ref, path, ref: ref.oursRef }),
        readFileAtRef({ ...ref, path, ref: ref.theirsRef }),
      ]);
      return { path, ours, theirs };
    })
  );
}

type ReplayResult =
  | { status: "noop"; pulled: boolean }
  | { status: "drift"; problem: string }
  | { status: "conflict"; files: SyncConflictFile[] }
  | {
      status: "replayed";
      /** Default-branch tip the replay commit is built on (CAS expectation). */
      baseSha: string;
      commitSha: string;
      manifest: StorePackageManifest;
      files: PackageRootFiles;
    };

/**
 * Rebuild the working branch as one commit on top of the current default tip:
 * the working branch's changed paths (except manifest.json) plus a manifest
 * recomputed from the full post-replay *.osn.yaml set.
 *
 * The tip itself must pass the integrity check first: Sync never rebuilds the
 * manifest over drift introduced outside Tegria.
 */
async function replayOntoDefault(
  repo: RepoRef & {
    gardenId: string;
    workingBranch: string;
    defaultBranch: string;
  }
): Promise<ReplayResult> {
  const [defaultTip, workingTip] = await Promise.all([
    getBranchHead(repo.token, repo.owner, repo.repo, repo.defaultBranch),
    getBranchHead(repo.token, repo.owner, repo.repo, repo.workingBranch),
  ]);

  const atTip = await readPackageAt(repo, defaultTip);
  if (typeof atTip === "string") return { status: "drift", problem: atTip };
  const problem = integrityProblem(atTip);
  if (problem) return { status: "drift", problem };

  const ours = await compareRefsDetailed({
    ...repo,
    base: defaultTip,
    head: workingTip,
  });
  if (ours.aheadBy <= 0) {
    // Nothing of ours to land; pull teammates' landed work into the working branch.
    if (workingTip === defaultTip) return { status: "noop", pulled: false };
    await forceUpdateWorkingBranch({
      ...repo,
      branch: repo.workingBranch,
      defaultBranch: repo.defaultBranch,
      sha: defaultTip,
    });
    return { status: "noop", pulled: true };
  }

  const theirs =
    ours.mergeBaseSha === defaultTip
      ? new Map<string, string | null>()
      : (
          await compareRefsDetailed({
            ...repo,
            base: ours.mergeBaseSha,
            head: defaultTip,
          })
        ).changed;

  const resolved = resolvedConflictPaths.get(repo.gardenId) ?? new Set<string>();
  const entries: TreeEntryUpdate[] = [];
  const conflictPaths: string[] = [];
  for (const [path, ourBlob] of ours.changed) {
    if (path === MANIFEST_PATH) continue;
    if (theirs.has(path) && theirs.get(path) !== ourBlob && !resolved.has(path)) {
      conflictPaths.push(path);
      continue;
    }
    entries.push(ourBlob ? { path, blobSha: ourBlob } : { path, remove: true });
  }
  if (conflictPaths.length) {
    return {
      status: "conflict",
      files: await loadConflictFiles({
        ...repo,
        paths: conflictPaths,
        oursRef: workingTip,
        theirsRef: defaultTip,
      }),
    };
  }

  const osnYamlByName = { ...atTip.osnYamlByName };
  await Promise.all(
    entries.map(async (entry) => {
      if (!isRootOsnYaml(entry.path)) return;
      if ("remove" in entry) {
        delete osnYamlByName[entry.path];
        return;
      }
      const text = await readFileAtRef({
        ...repo,
        path: entry.path,
        ref: workingTip,
      });
      if (text == null) delete osnYamlByName[entry.path];
      else osnYamlByName[entry.path] = text;
    })
  );

  let baseManifest: StorePackageManifest;
  try {
    baseManifest = parseManifest(atTip.manifestText);
  } catch {
    const ourManifest = await readFileAtRef({
      ...repo,
      path: MANIFEST_PATH,
      ref: workingTip,
    });
    baseManifest = parseManifest(ourManifest || "");
  }
  const { manifest, manifestText } =
    Object.keys(osnYamlByName).length === 0
      ? { manifest: baseManifest, manifestText: atTip.manifestText }
      : rebuildManifestFromYaml({ baseManifest, osnYamlByName });
  if (manifestText !== atTip.manifestText) {
    entries.push({ path: MANIFEST_PATH, content: manifestText });
  }

  if (!entries.length) {
    // Default already holds everything we changed; drop the stale history.
    await forceUpdateWorkingBranch({
      ...repo,
      branch: repo.workingBranch,
      defaultBranch: repo.defaultBranch,
      sha: defaultTip,
    });
    resolvedConflictPaths.delete(repo.gardenId);
    return { status: "noop", pulled: workingTip !== defaultTip };
  }

  const commitSha = await commitTreeOnParent({
    ...repo,
    parentSha: defaultTip,
    message: `tegria: sync OSNG package ${manifest.id} (manifest rebuilt from OSN YAML)`,
    entries,
  });
  await forceUpdateWorkingBranch({
    ...repo,
    branch: repo.workingBranch,
    defaultBranch: repo.defaultBranch,
    sha: commitSha,
  });
  resolvedConflictPaths.delete(repo.gardenId);

  return {
    status: "replayed",
    baseSha: defaultTip,
    commitSha,
    manifest,
    files: { manifestText, osnYamlByName },
  };
}

/**
 * Squash-merge the Sync PR without waiting ~60s for cached pulls.get
 * mergeability. `stale` means the default branch moved under the PR and the
 * caller should replay again.
 */
async function landSyncPull(
  repo: RepoRef & { pullNumber: number; commitTitle: string }
): Promise<
  | { status: "merged" }
  | { status: "stale" }
  | { status: "blocked"; message: string }
> {
  const started = Date.now();
  const deadlineMs = 45_000;
  let delayMs = 400;
  let lastMessage = "Cannot merge yet.";

  while (Date.now() - started < deadlineMs) {
    const mergeability = await getPullMergeability(repo);

    if (
      mergeability.mergeable === false ||
      mergeability.mergeableState === "dirty"
    ) {
      return { status: "stale" };
    }

    if (mergeability.mergeableState === "blocked") {
      return {
        status: "blocked",
        message:
          "GitHub reports this PR as blocked (checks/reviews). Abort or resolve on GitHub, then Sync again.",
      };
    }

    // Merge while clean OR still computing — do not wait for unknown→clean.
    if (mergeability.mergeable === true || isMergeabilityPending(mergeability)) {
      const mergeAttempt = await trySquashMergePullRequest(repo);
      if (mergeAttempt.ok) return { status: "merged" };
      lastMessage = mergeAttempt.message;
      if (!mergeAttempt.retryable) {
        return { status: "blocked", message: mergeAttempt.message };
      }
    } else {
      lastMessage = `Cannot merge yet (mergeable_state=${mergeability.mergeableState || "unknown"}).`;
    }

    await sleep(delayMs);
    delayMs = Math.min(Math.round(delayMs * 1.4), 2000);
  }

  return { status: "blocked", message: lastMessage };
}

async function ensureSyncPullRequest(
  repo: RepoRef & { workingBranch: string; defaultBranch: string; packageId: string },
  binding: GitGardenBinding
): Promise<{ pullNumber: number; binding: GitGardenBinding }> {
  let pullNumber = binding.openPrNumber;
  if (pullNumber) {
    try {
      await getPullMergeability({ ...repo, pullNumber });
    } catch {
      pullNumber = null;
    }
  }
  if (!pullNumber) {
    const pr = await createSyncPullRequest({
      ...repo,
      head: repo.workingBranch,
      base: repo.defaultBranch,
    });
    pullNumber = pr.number;
    binding = upsertGardenBinding({ ...binding, openPrNumber: pullNumber });
  }
  return { pullNumber, binding };
}

export async function syncLandGarden(gardenId: string): Promise<SyncLandResult> {
  try {
    return await withSyncLease(gardenId, () => syncLandGardenUnlocked(gardenId));
  } catch (e) {
    return {
      status: "blocked",
      pullNumber: null,
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

async function syncLandGardenUnlocked(gardenId: string): Promise<SyncLandResult> {
  const token = getStoredPat();
  if (!token) {
    return { status: "blocked", pullNumber: null, message: "No GitHub PAT stored." };
  }
  let binding = getGardenBinding(gardenId);
  if (!binding) {
    return {
      status: "blocked",
      pullNumber: null,
      message: "Garden is not connected.",
    };
  }

  await flushPendingQuietCommit();
  await refreshTeamReviewNow(gardenId);
  const open = getTeamReviewView(gardenId).coordination.open;
  if (open) {
    const caught = await catchUpToRealizedCommit(gardenId);
    return {
      status: "noop",
      pulled: caught.pulled,
      message: caught.message,
    };
  }
  await ensureManifestV2OnBranch(gardenId);
  binding = getGardenBinding(gardenId) || binding;

  const workingBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch: binding.defaultBranch || "main",
    preferred: binding.workingBranch,
  });
  if (!workingBranch) {
    return {
      status: "blocked",
      pullNumber: null,
      message:
        "Cannot Sync: GitHub token cannot create a working branch (403 on createRef). Check Contents write / org fine-grained PAT policy.",
    };
  }
  binding = upsertGardenBinding({ ...binding, workingBranch });

  const defaultBranch = binding.defaultBranch || "main";
  const repo: RepoRef = { token, owner: binding.owner, repo: binding.repo };
  /** Set once the default branch rejects a fast-forward while its tip is unchanged. */
  let defaultIsProtected = false;
  let landed = false;

  for (let attempt = 1; attempt <= MAX_LAND_ATTEMPTS && !landed; attempt++) {
    const replay = await replayOntoDefault({
      ...repo,
      gardenId,
      workingBranch,
      defaultBranch,
    });
    if (replay.status === "drift") {
      return {
        status: "drift",
        message: driftMessage(defaultBranch, replay.problem, false),
      };
    }
    if (replay.status === "noop") {
      return {
        status: "noop",
        pulled: replay.pulled,
        message: replay.pulled
          ? `Nothing new to land; pulled the latest ${defaultBranch}.`
          : `Up to date with ${defaultBranch}.`,
      };
    }
    if (replay.status === "conflict") {
      return {
        status: "conflict",
        pullNumber: binding.openPrNumber,
        workingBranch,
        defaultBranch,
        files: replay.files,
        message: CONFLICT_MESSAGE,
      };
    }

    rememberPackageSnapshot(gardenId, {
      owner: binding.owner,
      repo: binding.repo,
      defaultBranch,
      ref: workingBranch,
      ...buildGardenFromPackageRoot(replay.files),
    });

    if (!(await assertSyncLeaseAlive(gardenId))) {
      return {
        status: "blocked",
        pullNumber: binding.openPrNumber,
        message:
          "The Sync session expired before landing. The default branch was left unchanged.",
      };
    }

    if (!defaultIsProtected) {
      const ff = await tryFastForwardBranch({
        ...repo,
        branch: defaultBranch,
        sha: replay.commitSha,
      });
      if (ff.ok) {
        landed = true;
        break;
      }
      const tipNow = await getBranchHead(
        token,
        binding.owner,
        binding.repo,
        defaultBranch
      );
      // Someone landed first: replay onto the new tip.
      if (tipNow !== replay.baseSha) continue;
      defaultIsProtected = true;
    }

    const pr = await ensureSyncPullRequest(
      {
        ...repo,
        workingBranch,
        defaultBranch,
        packageId: replay.manifest.id,
      },
      binding
    );
    binding = pr.binding;
    if (!(await assertSyncLeaseAlive(gardenId))) {
      const defaultTip = await getBranchHead(
        token,
        binding.owner,
        binding.repo,
        defaultBranch
      );
      if (defaultTip === replay.commitSha) {
        landed = true;
        break;
      }
      return {
        status: "blocked",
        pullNumber: pr.pullNumber,
        message:
          "The Sync session expired before landing. The default branch was left unchanged.",
      };
    }
    const land = await landSyncPull({
      ...repo,
      pullNumber: pr.pullNumber,
      commitTitle: `tegria: sync OSNG package ${replay.manifest.id}`,
    });
    if (land.status === "merged") {
      landed = true;
      break;
    }
    if (land.status === "blocked") {
      return { status: "blocked", pullNumber: pr.pullNumber, message: land.message };
    }
  }

  if (!landed) {
    const paths = binding.openPrNumber
      ? (
          await listPullConflictFiles({ ...repo, pullNumber: binding.openPrNumber })
        ).filter((p) => p !== MANIFEST_PATH)
      : [];
    if (paths.length) {
      return {
        status: "conflict",
        pullNumber: binding.openPrNumber,
        workingBranch,
        defaultBranch,
        files: await loadConflictFiles({
          ...repo,
          paths,
          oursRef: workingBranch,
          theirsRef: defaultBranch,
        }),
        message: CONFLICT_MESSAGE,
      };
    }
    return {
      status: "blocked",
      pullNumber: binding.openPrNumber,
      message:
        "Other writers kept landing on the default branch during Sync. Sync again.",
    };
  }

  // Merged PRs and fast-forwarded heads both retire the working branch.
  await deleteBranch({ ...repo, branch: workingBranch });

  const nextBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch,
    preferred: null,
    allowReadFallback: true,
  });
  upsertGardenBinding({
    ...binding,
    workingBranch: nextBranch,
    openPrNumber: null,
  });

  // Re-check the landed tip: a PR squash-merge can absorb a concurrent
  // external change that the pre-land check never saw.
  let after;
  try {
    after = await loadPackageRepo(
      token,
      binding.owner,
      binding.repo,
      nextBranch || defaultBranch
    );
  } catch (e) {
    if (e instanceof PackageCodecError) {
      return { status: "drift", message: driftMessage(defaultBranch, e.message, true) };
    }
    throw e;
  }
  rememberPackageSnapshot(gardenId, after);

  return {
    status: "landed",
    workingBranch: nextBranch || defaultBranch,
    defaultBranch,
  };
}

/** Full abort: close open PR, delete working branch, clear pointers; pack stays. */
export async function abortSyncGarden(gardenId: string): Promise<void> {
  const token = getStoredPat();
  if (!token) return;
  const binding = getGardenBinding(gardenId);
  if (!binding) return;
  resolvedConflictPaths.delete(gardenId);

  if (binding.openPrNumber) {
    try {
      await closePullRequest({
        token,
        owner: binding.owner,
        repo: binding.repo,
        pullNumber: binding.openPrNumber,
      });
    } catch {
      /* ignore */
    }
  }

  if (binding.workingBranch) {
    try {
      if (
        await branchExists(
          token,
          binding.owner,
          binding.repo,
          binding.workingBranch
        )
      ) {
        await deleteBranch({
          token,
          owner: binding.owner,
          repo: binding.repo,
          branch: binding.workingBranch,
        });
      }
    } catch {
      /* ignore */
    }
  }

  const nextBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch: binding.defaultBranch || "main",
    preferred: null,
    allowReadFallback: true,
  });
  upsertGardenBinding({
    ...binding,
    workingBranch: nextBranch,
    openPrNumber: null,
  });
}

/** Commit a resolved conflict file onto the working branch (ours or theirs body). */
export async function commitConflictResolution(args: {
  gardenId: string;
  path: string;
  content: string;
}): Promise<void> {
  const token = getStoredPat();
  if (!token) throw new Error("No GitHub PAT stored.");
  const binding = getGardenBinding(args.gardenId);
  if (!binding?.workingBranch) throw new Error("No working branch.");
  await commitPackageFiles({
    token,
    owner: binding.owner,
    repo: binding.repo,
    branch: binding.workingBranch,
    message: `tegria: resolve conflict in ${args.path}`,
    updates: [{ path: args.path, content: args.content }],
  });
  const resolved = resolvedConflictPaths.get(args.gardenId) ?? new Set<string>();
  resolved.add(args.path);
  resolvedConflictPaths.set(args.gardenId, resolved);
}
