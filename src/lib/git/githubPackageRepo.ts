/**
 * GitHub package-repo helpers: read package root, working branch, quiet commits.
 * Sync / PR / merge land in Phase 5.
 */

import { Octokit } from "@octokit/rest";
import type { StoreGarden, StorePackageManifest, StoreVolumeEnvelope } from "../osngStoreClient";
import { GitHubAuthError } from "./githubPatAuth";
import {
  buildGardenFromPackageRoot,
  buildVolumeEnvelope,
  isOsnYamlFilename,
  MANIFEST_VERSION_INVENTORY,
  serializeManifest,
  type PackageFileUpdate,
  type PackageRootFiles,
  type RawOsn,
  PackageCodecError,
} from "./osngPackageCodec";

export class GitHubRepoError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "GitHubRepoError";
    this.status = status;
  }
}

export function createOctokit(token: string): Octokit {
  return new Octokit({ auth: token.trim() });
}

export type LoadedPackageRepo = {
  owner: string;
  repo: string;
  defaultBranch: string;
  ref: string;
  manifest: StorePackageManifest;
  garden: StoreGarden;
  byId: Map<string, RawOsn>;
  fileNameById: Map<string, string>;
  /** Last-read package-root file bodies (for quiet-commit diffs). */
  textByPath: Record<string, string>;
};

function decodeBase64Utf8(content: string): string {
  const cleaned = content.replace(/\n/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function githubErrorBodyMessage(e: unknown): string {
  if (!e || typeof e !== "object") return "";
  const data = (e as { response?: { data?: unknown } }).response?.data;
  if (!data || typeof data !== "object" || !("message" in data)) return "";
  return String((data as { message?: unknown }).message || "").trim();
}

async function getRepoMeta(
  octokit: Octokit,
  owner: string,
  repo: string
): Promise<{ defaultBranch: string }> {
  try {
    const { data } = await octokit.rest.repos.get({ owner, repo });
    return { defaultBranch: data.default_branch || "main" };
  } catch (e) {
    throw mapOctokitError(e, `Cannot access repository ${owner}/${repo}`);
  }
}

/** GitHub repo with no commits yet — Connect offers to initialize it. */
export class EmptyRepositoryError extends Error {
  owner: string;
  repo: string;
  constructor(owner: string, repo: string) {
    super(
      `${owner}/${repo} is empty (no commits yet). Initialize it as an OSNG garden to connect.`
    );
    this.name = "EmptyRepositoryError";
    this.owner = owner;
    this.repo = repo;
  }
}

function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * Day zero: write an empty v2 manifest as the repo's first commit. The Git
 * Data API refuses empty repos; the Contents API creates the default branch.
 */
export async function initializeEmptyPackageRepo(args: {
  token: string;
  owner: string;
  repo: string;
  title?: string;
}): Promise<void> {
  const title = args.title?.trim() || args.repo;
  const manifestText = serializeManifest({
    manifest_version: MANIFEST_VERSION_INVENTORY,
    id: args.repo.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
    title,
    root_osn_id: "",
    osns: [],
  });
  const octokit = createOctokit(args.token);
  try {
    await octokit.rest.repos.createOrUpdateFileContents({
      owner: args.owner,
      repo: args.repo,
      path: "manifest.json",
      message: "tegria: initialize OSNG garden",
      content: encodeBase64Utf8(manifestText),
    });
  } catch (e) {
    throw mapOctokitError(e, `Cannot initialize ${args.owner}/${args.repo}`);
  }
}

function mapOctokitError(e: unknown, fallback: string): GitHubRepoError {
  if (e && typeof e === "object" && "status" in e) {
    const status = Number((e as { status?: number }).status || 0);
    const ghMsg = githubErrorBodyMessage(e);
    const msg =
      ghMsg ||
      (e as { message?: string }).message ||
      fallback;
    if (status === 404) {
      return new GitHubRepoError(
        `Repository not found or token lacks access: ${fallback}`,
        404
      );
    }
    if (status === 401 || status === 403) {
      // Prefer GitHub's body (scopes, SSO, org lifetime policy, etc.) over a generic hint.
      return new GitHubRepoError(
        ghMsg
          ? `GitHub auth failed (${status}): ${ghMsg}`
          : `GitHub auth failed (${status}): check your personal access token scopes.`,
        status
      );
    }
    return new GitHubRepoError(msg, status);
  }
  return new GitHubRepoError(e instanceof Error ? e.message : fallback);
}

/**
 * Read package files from repo root at the given ref (default branch tip).
 */
export async function readPackageRootFiles(
  octokit: Octokit,
  owner: string,
  repo: string,
  ref: string
): Promise<PackageRootFiles> {
  let entries: Array<{ name: string; type: string; path: string }>;
  try {
    const { data } = await octokit.rest.repos.getContent({
      owner,
      repo,
      path: "",
      ref,
      headers: { "If-None-Match": "" },
    });
    if (!Array.isArray(data)) {
      throw new GitHubRepoError(
        "Repository root is not a directory — expected a package root."
      );
    }
    entries = data.map((d) => ({
      name: d.name,
      type: d.type,
      path: d.path,
    }));
  } catch (e) {
    if (e instanceof GitHubRepoError || e instanceof PackageCodecError) throw e;
    if (/repository is empty/i.test(githubErrorBodyMessage(e))) {
      throw new EmptyRepositoryError(owner, repo);
    }
    throw mapOctokitError(e, `Failed to list ${owner}/${repo} root`);
  }

  const fileEntries = entries.filter((e) => e.type === "file");
  const hasManifest = fileEntries.some((e) => e.name === "manifest.json");
  const osnFiles = fileEntries.filter((e) => isOsnYamlFilename(e.name));

  if (!hasManifest && osnFiles.length === 0) {
    throw new PackageCodecError(
      "Not an OSNG package repo: root needs manifest.json and at least one *.osn.yaml."
    );
  }

  async function fetchFile(path: string): Promise<string> {
    try {
      const { data } = await octokit.rest.repos.getContent({
        owner,
        repo,
        path,
        ref,
        headers: { "If-None-Match": "" },
      });
      if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
        throw new GitHubRepoError(`Expected file at ${path}`);
      }
      return decodeBase64Utf8(String(data.content || ""));
    } catch (e) {
      if (e instanceof GitHubRepoError) throw e;
      throw mapOctokitError(e, `Failed to read ${path}`);
    }
  }

  let manifestText = "";
  if (hasManifest) {
    manifestText = await fetchFile("manifest.json");
  }

  const osnYamlByName: Record<string, string> = {};
  for (const f of osnFiles) {
    osnYamlByName[f.name] = await fetchFile(f.path);
  }

  return { manifestText, osnYamlByName };
}

export async function loadPackageRepo(
  token: string,
  owner: string,
  repo: string,
  ref?: string
): Promise<LoadedPackageRepo> {
  const octokit = createOctokit(token);
  const meta = await getRepoMeta(octokit, owner, repo);
  const branch = (ref || meta.defaultBranch).trim() || meta.defaultBranch;
  if (branch === "tegria/review") {
    throw new GitHubRepoError(
      "tegria/review is coordination state, not an OSNG package."
    );
  }
  const files = await readPackageRootFiles(octokit, owner, repo, branch);
  try {
    const built = buildGardenFromPackageRoot(files);
    return {
      owner,
      repo,
      defaultBranch: meta.defaultBranch,
      ref: branch,
      manifest: built.manifest,
      garden: built.garden,
      byId: built.byId,
      fileNameById: built.fileNameById,
      textByPath: built.textByPath,
    };
  } catch (e) {
    if (e instanceof PackageCodecError) throw e;
    throw e;
  }
}

export function makeWorkingBranchName(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")
    .toLowerCase();
  const rand = Math.random().toString(36).slice(2, 8);
  return `tegria/osng-${stamp}-${rand}`;
}

async function getBranchHeadSha(
  octokit: Octokit,
  owner: string,
  repo: string,
  branch: string
): Promise<string> {
  try {
    // Browser caches git.getRef for max-age=60; refs move on every commit.
    const { data } = await octokit.rest.git.getRef({
      owner,
      repo,
      ref: `heads/${branch}`,
      headers: { "If-None-Match": "" },
    });
    return data.object.sha;
  } catch (e) {
    throw mapOctokitError(e, `Cannot read branch ${branch}`);
  }
}

export async function branchExists(
  token: string,
  owner: string,
  repo: string,
  branch: string
): Promise<boolean> {
  const octokit = createOctokit(token);
  try {
    await octokit.rest.git.getRef({
      owner,
      repo,
      ref: `heads/${branch}`,
      headers: { "If-None-Match": "" },
    });
    return true;
  } catch (e) {
    const status =
      e && typeof e === "object" && "status" in e
        ? Number((e as { status?: number }).status || 0)
        : 0;
    if (status === 404) return false;
    throw mapOctokitError(e, `Cannot check branch ${branch}`);
  }
}

function isForbiddenGitError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const status =
    "status" in e
      ? Number((e as { status?: number }).status || 0)
      : Number(
          (e as { response?: { status?: number } }).response?.status || 0
        );
  return status === 403 || status === 401;
}

/**
 * Pick a ref to read the package from — never creates a branch.
 * Prefers an existing working branch; otherwise the default branch.
 */
export async function resolvePackageReadRef(args: {
  token: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  preferred?: string | null;
}): Promise<string> {
  const preferred = String(args.preferred || "").trim();
  if (preferred && preferred !== "tegria/review") {
    try {
      if (
        await branchExists(args.token, args.owner, args.repo, preferred)
      ) {
        return preferred;
      }
    } catch {
      /* fall through to default */
    }
  }
  return args.defaultBranch || "main";
}

/**
 * Ensure a Tegria working branch exists (from default tip). Reuses
 * `preferred` when that ref still exists; otherwise creates a new branch.
 *
 * When `allowReadFallback` is true and createRef is forbidden (403), returns
 * null instead of throwing so Connect/gallery can still read the default tip.
 */
export async function ensureWorkingBranch(args: {
  token: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  preferred?: string | null;
  /** Soft-fail createRef 403 → return null (do not treat default as working). */
  allowReadFallback?: boolean;
}): Promise<string | null> {
  const { token, owner, repo, defaultBranch } = args;
  const preferred = String(args.preferred || "").trim();
  if (preferred && preferred !== "tegria/review") {
    if (await branchExists(token, owner, repo, preferred)) {
      return preferred;
    }
  }
  const octokit = createOctokit(token);
  const baseSha = await getBranchHeadSha(octokit, owner, repo, defaultBranch);
  const name = makeWorkingBranchName();
  try {
    await octokit.rest.git.createRef({
      owner,
      repo,
      ref: `refs/heads/${name}`,
      sha: baseSha,
    });
  } catch (e) {
    if (args.allowReadFallback && isForbiddenGitError(e)) {
      return null;
    }
    throw mapOctokitError(
      e,
      `Cannot create working branch ${name} from ${defaultBranch}`
    );
  }
  return name;
}

/**
 * Commit package-root file updates onto `branch` via the Git Data API.
 * Leaves the default branch untouched.
 */
export async function commitPackageFiles(args: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  message: string;
  updates: PackageFileUpdate[];
}): Promise<{ commitSha: string }> {
  const { token, owner, repo, branch, message, updates } = args;
  if (branch === "tegria/review") {
    throw new GitHubRepoError(
      "Refusing to write OSNG package files onto tegria/review."
    );
  }
  if (!updates.length) {
    return { commitSha: "" };
  }
  const octokit = createOctokit(token);
  const headSha = await getBranchHeadSha(octokit, owner, repo, branch);
  let baseTreeSha: string;
  try {
    const { data: commit } = await octokit.rest.git.getCommit({
      owner,
      repo,
      commit_sha: headSha,
    });
    baseTreeSha = commit.tree.sha;
  } catch (e) {
    throw mapOctokitError(e, "Cannot read working-branch tip commit");
  }

  const treeItems: Array<{
    path: string;
    mode: "100644";
    type: "blob";
    sha: string;
  }> = [];
  for (const file of updates) {
    try {
      const { data: blob } = await octokit.rest.git.createBlob({
        owner,
        repo,
        content: file.content,
        encoding: "utf-8",
      });
      treeItems.push({
        path: file.path,
        mode: "100644",
        type: "blob",
        sha: blob.sha,
      });
    } catch (e) {
      throw mapOctokitError(e, `Cannot create blob for ${file.path}`);
    }
  }

  let treeSha: string;
  try {
    const { data: tree } = await octokit.rest.git.createTree({
      owner,
      repo,
      base_tree: baseTreeSha,
      tree: treeItems,
    });
    treeSha = tree.sha;
  } catch (e) {
    throw mapOctokitError(e, "Cannot create commit tree");
  }

  let commitSha: string;
  try {
    const { data: commit } = await octokit.rest.git.createCommit({
      owner,
      repo,
      message,
      tree: treeSha,
      parents: [headSha],
    });
    commitSha = commit.sha;
  } catch (e) {
    throw mapOctokitError(e, "Cannot create commit");
  }

  try {
    await octokit.rest.git.updateRef({
      owner,
      repo,
      ref: `heads/${branch}`,
      sha: commitSha,
    });
  } catch (e) {
    throw mapOctokitError(e, `Cannot update branch ${branch}`);
  }

  return { commitSha };
}

export function volumeFromLoaded(
  loaded: LoadedPackageRepo,
  volumeRootId: string
): StoreVolumeEnvelope {
  return buildVolumeEnvelope(
    volumeRootId,
    loaded.manifest.id,
    loaded.byId
  );
}

export async function deleteBranch(args: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
}): Promise<void> {
  const { token, owner, repo, branch } = args;
  if (
    !branch ||
    branch === "main" ||
    branch === "master" ||
    branch === "tegria/review"
  ) {
    throw new GitHubRepoError(`Refusing to delete protected branch name: ${branch}`);
  }
  const octokit = createOctokit(token);
  try {
    await octokit.rest.git.deleteRef({
      owner,
      repo,
      ref: `heads/${branch}`,
    });
  } catch (e) {
    const status =
      e && typeof e === "object" && "status" in e
        ? Number((e as { status?: number }).status || 0)
        : 0;
    if (status === 404) return;
    throw mapOctokitError(e, `Cannot delete branch ${branch}`);
  }
}

export async function createSyncPullRequest(args: {
  token: string;
  owner: string;
  repo: string;
  head: string;
  base: string;
  packageId: string;
  title?: string;
  body?: string;
}): Promise<{ number: number; htmlUrl: string }> {
  const octokit = createOctokit(args.token);
  try {
    const { data } = await octokit.rest.pulls.create({
      owner: args.owner,
      repo: args.repo,
      title: args.title || `tegria: sync OSNG package ${args.packageId}`,
      head: args.head,
      base: args.base,
      body:
        args.body ||
        "Temporary Tegria Sync PR — squash-merged automatically when clean.",
    });
    return { number: data.number, htmlUrl: data.html_url };
  } catch (e) {
    throw mapOctokitError(e, "Cannot create Sync pull request");
  }
}

export async function getPullMergeability(args: {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
}): Promise<{
  mergeable: boolean | null;
  mergeableState: string;
  title: string;
}> {
  const octokit = createOctokit(args.token);
  try {
    // Browser caches pulls.get (~60s). Cache-Control is forbidden by GitHub
    // CORS preflight; empty If-None-Match is allowed and forces a fresh body.
    const { data } = await octokit.rest.pulls.get({
      owner: args.owner,
      repo: args.repo,
      pull_number: args.pullNumber,
      headers: {
        "If-None-Match": "",
      },
    });
    return {
      mergeable: data.mergeable,
      mergeableState: String(data.mergeable_state || ""),
      title: data.title,
    };
  } catch (e) {
    throw mapOctokitError(e, `Cannot read PR #${args.pullNumber}`);
  }
}

export type SquashMergeAttempt =
  | { ok: true }
  | { ok: false; retryable: boolean; status?: number; message: string };

/** One squash-merge attempt; 405/409 while GitHub is still computing are retryable. */
export async function trySquashMergePullRequest(args: {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
  commitTitle: string;
}): Promise<SquashMergeAttempt> {
  const octokit = createOctokit(args.token);
  try {
    await octokit.rest.pulls.merge({
      owner: args.owner,
      repo: args.repo,
      pull_number: args.pullNumber,
      merge_method: "squash",
      commit_title: args.commitTitle,
    });
    return { ok: true };
  } catch (e) {
    const status =
      e && typeof e === "object" && "status" in e
        ? Number((e as { status?: number }).status || 0)
        : 0;
    const message =
      githubErrorBodyMessage(e) ||
      (e as { message?: string })?.message ||
      `Cannot squash-merge PR #${args.pullNumber}`;
    const lower = message.toLowerCase();
    const retryable =
      status === 405 ||
      status === 409 ||
      lower.includes("not mergeable") ||
      lower.includes("mergeable") ||
      lower.includes("base branch was modified") ||
      lower.includes("try again");
    return { ok: false, retryable, status: status || undefined, message };
  }
}

export async function squashMergePullRequest(args: {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
  commitTitle: string;
}): Promise<void> {
  const result = await trySquashMergePullRequest(args);
  if (!result.ok) {
    throw new GitHubRepoError(
      result.message || `Cannot squash-merge PR #${args.pullNumber}`,
      result.status
    );
  }
}

export async function closePullRequest(args: {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
}): Promise<void> {
  const octokit = createOctokit(args.token);
  try {
    await octokit.rest.pulls.update({
      owner: args.owner,
      repo: args.repo,
      pull_number: args.pullNumber,
      state: "closed",
    });
  } catch (e) {
    throw mapOctokitError(e, `Cannot close PR #${args.pullNumber}`);
  }
}

export async function listPullConflictFiles(args: {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
}): Promise<string[]> {
  const octokit = createOctokit(args.token);
  try {
    const { data } = await octokit.rest.pulls.listFiles({
      owner: args.owner,
      repo: args.repo,
      pull_number: args.pullNumber,
      per_page: 100,
    });
    return data
      .filter((f) => f.status === "modified" || f.status === "added" || f.status === "removed")
      .map((f) => f.filename);
  } catch (e) {
    throw mapOctokitError(e, `Cannot list files for PR #${args.pullNumber}`);
  }
}

export async function compareBranches(args: {
  token: string;
  owner: string;
  repo: string;
  base: string;
  head: string;
}): Promise<{ aheadBy: number; files: string[] }> {
  const octokit = createOctokit(args.token);
  try {
    const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
      owner: args.owner,
      repo: args.repo,
      basehead: `${args.base}...${args.head}`,
    });
    return {
      aheadBy: data.ahead_by,
      files: (data.files || []).map((f) => f.filename),
    };
  } catch (e) {
    throw mapOctokitError(e, `Cannot compare ${args.base}...${args.head}`);
  }
}

export async function getBranchHead(
  token: string,
  owner: string,
  repo: string,
  branch: string
): Promise<string> {
  return getBranchHeadSha(createOctokit(token), owner, repo, branch);
}

/** Blob SHA per changed path; `null` means the path was removed. */
export type ChangedPathBlobs = Map<string, string | null>;

/**
 * Three-dot compare `base...head`: merge base, commits unique to head, and
 * each changed path → its blob SHA at head (renames become remove + add).
 */
export async function compareRefsDetailed(args: {
  token: string;
  owner: string;
  repo: string;
  base: string;
  head: string;
}): Promise<{ aheadBy: number; mergeBaseSha: string; changed: ChangedPathBlobs }> {
  const octokit = createOctokit(args.token);
  try {
    const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
      owner: args.owner,
      repo: args.repo,
      basehead: `${args.base}...${args.head}`,
      headers: { "If-None-Match": "" },
    });
    const changed: ChangedPathBlobs = new Map();
    for (const f of data.files || []) {
      if (f.status === "renamed" && f.previous_filename) {
        changed.set(f.previous_filename, null);
      }
      changed.set(f.filename, f.status === "removed" ? null : f.sha || null);
    }
    return {
      aheadBy: data.ahead_by,
      mergeBaseSha: data.merge_base_commit.sha,
      changed,
    };
  } catch (e) {
    throw mapOctokitError(e, `Cannot compare ${args.base}...${args.head}`);
  }
}

/** Tree entry for {@link commitTreeOnParent}: new text, an existing blob, or a deletion. */
export type TreeEntryUpdate =
  | { path: string; content: string }
  | { path: string; blobSha: string }
  | { path: string; remove: true };

/**
 * Create a commit whose parent is `parentSha` (tree = parent tree + entries).
 * Does not move any ref.
 */
export async function commitTreeOnParent(args: {
  token: string;
  owner: string;
  repo: string;
  parentSha: string;
  message: string;
  entries: TreeEntryUpdate[];
}): Promise<string> {
  const { token, owner, repo, parentSha } = args;
  const octokit = createOctokit(token);
  let baseTreeSha: string;
  try {
    const { data: commit } = await octokit.rest.git.getCommit({
      owner,
      repo,
      commit_sha: parentSha,
    });
    baseTreeSha = commit.tree.sha;
  } catch (e) {
    throw mapOctokitError(e, "Cannot read parent commit");
  }

  const treeItems: Array<{
    path: string;
    mode: "100644";
    type: "blob";
    sha: string | null;
  }> = [];
  for (const entry of args.entries) {
    if ("remove" in entry) {
      treeItems.push({ path: entry.path, mode: "100644", type: "blob", sha: null });
      continue;
    }
    if ("blobSha" in entry) {
      treeItems.push({
        path: entry.path,
        mode: "100644",
        type: "blob",
        sha: entry.blobSha,
      });
      continue;
    }
    try {
      const { data: blob } = await octokit.rest.git.createBlob({
        owner,
        repo,
        content: entry.content,
        encoding: "utf-8",
      });
      treeItems.push({ path: entry.path, mode: "100644", type: "blob", sha: blob.sha });
    } catch (e) {
      throw mapOctokitError(e, `Cannot create blob for ${entry.path}`);
    }
  }

  let treeSha: string;
  try {
    const { data: tree } = await octokit.rest.git.createTree({
      owner,
      repo,
      base_tree: baseTreeSha,
      tree: treeItems,
    });
    treeSha = tree.sha;
  } catch (e) {
    throw mapOctokitError(e, "Cannot create commit tree");
  }

  try {
    const { data: commit } = await octokit.rest.git.createCommit({
      owner,
      repo,
      message: args.message,
      tree: treeSha,
      parents: [parentSha],
    });
    return commit.sha;
  } catch (e) {
    throw mapOctokitError(e, "Cannot create commit");
  }
}

/**
 * Compare-and-swap land: move `branch` to `sha` only as a fast-forward.
 * GitHub rejects the update if `branch` moved past `sha`'s parent, or if the
 * branch is protected; callers re-read the tip to tell those apart.
 */
export async function tryFastForwardBranch(args: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  sha: string;
}): Promise<{ ok: true } | { ok: false; status?: number; message: string }> {
  const octokit = createOctokit(args.token);
  try {
    await octokit.rest.git.updateRef({
      owner: args.owner,
      repo: args.repo,
      ref: `heads/${args.branch}`,
      sha: args.sha,
      force: false,
    });
    return { ok: true };
  } catch (e) {
    const status =
      e && typeof e === "object" && "status" in e
        ? Number((e as { status?: number }).status || 0)
        : 0;
    if (status !== 422 && status !== 403 && status !== 409) {
      throw mapOctokitError(e, `Cannot update branch ${args.branch}`);
    }
    return {
      ok: false,
      status,
      message:
        githubErrorBodyMessage(e) ||
        (e as { message?: string })?.message ||
        `Cannot fast-forward ${args.branch}`,
    };
  }
}

/** Point a Tegria working branch at `sha` (history rewrite is intended). */
export async function forceUpdateWorkingBranch(args: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  defaultBranch: string;
  sha: string;
}): Promise<void> {
  const { branch } = args;
  if (
    !branch ||
    branch === args.defaultBranch ||
    branch === "main" ||
    branch === "master" ||
    branch === "tegria/review"
  ) {
    throw new GitHubRepoError(`Refusing to force-update protected branch name: ${branch}`);
  }
  const octokit = createOctokit(args.token);
  try {
    await octokit.rest.git.updateRef({
      owner: args.owner,
      repo: args.repo,
      ref: `heads/${branch}`,
      sha: args.sha,
      force: true,
    });
  } catch (e) {
    throw mapOctokitError(e, `Cannot update branch ${branch}`);
  }
}

export async function readFileAtRef(args: {
  token: string;
  owner: string;
  repo: string;
  path: string;
  ref: string;
}): Promise<string | null> {
  const octokit = createOctokit(args.token);
  try {
    const { data } = await octokit.rest.repos.getContent({
      owner: args.owner,
      repo: args.repo,
      path: args.path,
      ref: args.ref,
    });
    if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
      return null;
    }
    return decodeBase64Utf8(String(data.content || ""));
  } catch (e) {
    const status =
      e && typeof e === "object" && "status" in e
        ? Number((e as { status?: number }).status || 0)
        : 0;
    if (status === 404) return null;
    throw mapOctokitError(e, `Cannot read ${args.path} at ${args.ref}`);
  }
}

export function formatGitError(err: unknown): string {
  if (err instanceof PackageCodecError) return err.message;
  if (err instanceof GitHubRepoError) return err.message;
  if (err instanceof GitHubAuthError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}
