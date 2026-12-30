/**
 * Git protocol for team Realize coordination and archive.
 * Live state and closed records live on `tegria/review`, never on the default
 * OSNG branch. Package load, quiet commit, and Sync must not treat this branch
 * as a garden package or working branch.
 */

import {
  branchExists,
  closePullRequest,
  commitTreeOnParent,
  createOctokit,
  createSyncPullRequest,
  deleteBranch,
  getBranchHead,
  getPullMergeability,
  GitHubRepoError,
  trySquashMergePullRequest,
  type TreeEntryUpdate,
} from "./githubPackageRepo";

export const REVIEW_BRANCH = "tegria/review";
export const COORDINATION_PATH = "tegria/realizations/coordination.json";
export const LEASE_RENEW_MS = 60_000;
export const LEASE_EXPIRE_MS = 120_000;
export const REVIEW_POLL_MS = 30_000;

export const EDITION_BLOCK_MESSAGE =
  "No editions are allowed during team attestation phase. Review evidences to enable progress.";
export const SYNC_WAIT_HOVER = "Sync waits until team attestation finishes.";
export const TEAM_OFFER_LINE =
  "Team is ready. Click a volume to realize it for review.";
export const TEAM_ACCEPT_LINE =
  "Team Realize accepted. Building this volume.";
export const TEAM_RESERVE_LINE = "Reserving the team review on GitHub.";
export const TEAM_UNSHARED_LINE =
  "Checking that no unshared OSNG files appeared.";
export const TEAM_PIN_LINE = "Pinning the default-branch commit.";
export const TEAM_LOAD_LINE = "Loading the realized volume.";
export function offerHoldBlockMessage(login: string): string {
  return `Edit and Sync wait because ${login} has a team Realize offer.`;
}
export const EDIT_EXPIRED_MESSAGE =
  "The editing session expired and the edits were discarded.";
export const CATCH_UP_SYNC_MESSAGE =
  "Sync to load the realized OSNG before attesting.";

export type LeaseKind = "edit" | "sync";

export type TeamLease = {
  sessionId: string;
  kind: LeaseKind;
  ownerGithubId: number;
  ownerLogin: string;
  workingBranch: string | null;
  preSessionCommit: string | null;
  renewedAt: string;
};

export type RequiredEvidence = {
  osnId: string;
  evidenceId: string;
  ownerGithubId: number;
};

export type OpenReview = {
  id: string;
  volumeRoot: string;
  status: "building" | "review";
  realizedCommit: string;
  initiatingOwnerId: number;
  initiatingLogin: string;
  heartbeatAt: string;
  runId: string | null;
  label: string;
  tag: string | null;
  requiredOwners: number[];
  requiredEvidence: RequiredEvidence[];
  copyStatus: "none" | "copied";
};

export type OfferHold = {
  sessionId: string;
  ownerGithubId: number;
  ownerLogin: string;
  renewedAt: string;
};

export type Coordination = {
  open: OpenReview | null;
  offerHold: OfferHold | null;
  leases: TeamLease[];
};

export type RepoAuth = {
  token: string;
  owner: string;
  repo: string;
};

export type CoordinationSnapshot = {
  coordination: Coordination;
  blobSha: string | null;
  branchSha: string | null;
  githubDateMs: number;
};

export type ArchiveFile = {
  path: string;
  content: string;
  encoding: "utf-8" | "base64";
};

const EMPTY_COORDINATION: Coordination = {
  open: null,
  offerHold: null,
  leases: [],
};

let lastGithubDateMs = Date.now();

export function isReviewBranch(name: string | null | undefined): boolean {
  return String(name || "").trim() === REVIEW_BRANCH;
}

export function realizationTagName(id: string): string {
  return `tegria-realization-${id}`;
}

export function githubNowMs(): number {
  return lastGithubDateMs;
}

function rememberGithubDate(headers: unknown): number {
  if (headers && typeof headers === "object" && "date" in headers) {
    const raw = String((headers as { date?: string }).date || "");
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      lastGithubDateMs = parsed;
      return parsed;
    }
  }
  lastGithubDateMs = Date.now();
  return lastGithubDateMs;
}

function statusOf(e: unknown): number {
  if (!e || typeof e !== "object") return 0;
  if ("status" in e) return Number((e as { status?: number }).status || 0);
  return Number(
    (e as { response?: { status?: number } }).response?.status || 0
  );
}

function failClosed(e: unknown, fallback: string): never {
  const status = statusOf(e);
  if (status === 403 || status === 429) {
    throw new GitHubRepoError(
      "GitHub is unreachable or rate-limited. The displayed OSNG was left unchanged.",
      status
    );
  }
  if (e instanceof GitHubRepoError) throw e;
  throw new GitHubRepoError(
    e instanceof Error ? e.message : fallback,
    status || undefined
  );
}

function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function decodeBase64Utf8(content: string): string {
  const cleaned = content.replace(/\n/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function parseCoordination(text: string): Coordination {
  try {
    const raw = JSON.parse(text) as Partial<Coordination>;
    const hold = raw.offerHold;
    return {
      open: raw.open && typeof raw.open === "object" ? (raw.open as OpenReview) : null,
      offerHold:
        hold &&
        typeof hold === "object" &&
        String((hold as OfferHold).sessionId || "").trim()
          ? (hold as OfferHold)
          : null,
      leases: Array.isArray(raw.leases) ? (raw.leases as TeamLease[]) : [],
    };
  } catch {
    return { ...EMPTY_COORDINATION };
  }
}

export function serializeCoordination(coord: Coordination): string {
  return `${JSON.stringify(coord, null, 2)}\n`;
}

export function leaseExpired(lease: TeamLease, nowMs: number): boolean {
  const renewed = Date.parse(lease.renewedAt);
  if (!Number.isFinite(renewed)) return true;
  return nowMs - renewed > LEASE_EXPIRE_MS;
}

export function offerHoldExpired(hold: OfferHold, nowMs: number): boolean {
  const renewed = Date.parse(hold.renewedAt);
  if (!Number.isFinite(renewed)) return true;
  return nowMs - renewed > LEASE_EXPIRE_MS;
}

export function liveOfferHold(
  coord: Coordination,
  nowMs: number
): OfferHold | null {
  const hold = coord.offerHold;
  if (!hold || offerHoldExpired(hold, nowMs)) return null;
  return hold;
}

export function heartbeatExpired(open: OpenReview, nowMs: number): boolean {
  if (open.status !== "building") return false;
  const beat = Date.parse(open.heartbeatAt);
  if (!Number.isFinite(beat)) return true;
  return nowMs - beat > LEASE_EXPIRE_MS;
}

export function activeLeases(coord: Coordination, nowMs: number): TeamLease[] {
  return coord.leases.filter((lease) => !leaseExpired(lease, nowMs));
}

async function readReviewTip(
  auth: RepoAuth
): Promise<{ sha: string; dateMs: number } | null> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.git.getRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `heads/${REVIEW_BRANCH}`,
      headers: { "If-None-Match": "" },
    });
    return { sha: res.data.object.sha, dateMs: rememberGithubDate(res.headers) };
  } catch (e) {
    if (statusOf(e) === 404) return null;
    failClosed(e, `Cannot read ${REVIEW_BRANCH}`);
  }
}

export async function readReviewTipConditional(
  auth: RepoAuth,
  etag: string | null
): Promise<
  | { status: "missing" }
  | { status: "unchanged"; etag: string | null }
  | { status: "changed"; sha: string; etag: string | null }
> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.git.getRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `heads/${REVIEW_BRANCH}`,
      headers: etag ? { "If-None-Match": etag } : { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    const nextEtag =
      res.headers && typeof res.headers === "object" && "etag" in res.headers
        ? String((res.headers as { etag?: string }).etag || "") || null
        : null;
    return { status: "changed", sha: res.data.object.sha, etag: nextEtag };
  } catch (e) {
    const status = statusOf(e);
    if (status === 404) return { status: "missing" };
    if (status === 304) return { status: "unchanged", etag };
    failClosed(e, `Cannot poll ${REVIEW_BRANCH}`);
  }
}

async function createOrphanReviewBranch(
  auth: RepoAuth,
  coord: Coordination
): Promise<void> {
  const octokit = createOctokit(auth.token);
  const body = serializeCoordination(coord);
  try {
    const { data: blob } = await octokit.rest.git.createBlob({
      owner: auth.owner,
      repo: auth.repo,
      content: body,
      encoding: "utf-8",
    });
    const { data: tree } = await octokit.rest.git.createTree({
      owner: auth.owner,
      repo: auth.repo,
      tree: [
        {
          path: COORDINATION_PATH,
          mode: "100644",
          type: "blob",
          sha: blob.sha,
        },
      ],
    });
    const { data: commit } = await octokit.rest.git.createCommit({
      owner: auth.owner,
      repo: auth.repo,
      message: "tegria: create review coordination branch",
      tree: tree.sha,
      parents: [],
    });
    await octokit.rest.git.createRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `refs/heads/${REVIEW_BRANCH}`,
      sha: commit.sha,
    });
  } catch (e) {
    if (await branchExists(auth.token, auth.owner, auth.repo, REVIEW_BRANCH)) {
      return;
    }
    failClosed(e, `Cannot create ${REVIEW_BRANCH}`);
  }
}

export async function ensureReviewBranch(
  auth: RepoAuth,
  initial: Coordination = EMPTY_COORDINATION
): Promise<void> {
  if (await branchExists(auth.token, auth.owner, auth.repo, REVIEW_BRANCH)) {
    return;
  }
  await createOrphanReviewBranch(auth, initial);
}

export async function readCoordination(
  auth: RepoAuth
): Promise<CoordinationSnapshot> {
  const tip = await readReviewTip(auth);
  if (!tip) {
    return {
      coordination: {
        open: null,
        offerHold: null,
        leases: [],
      },
      blobSha: null,
      branchSha: null,
      githubDateMs: githubNowMs(),
    };
  }
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.repos.getContent({
      owner: auth.owner,
      repo: auth.repo,
      path: COORDINATION_PATH,
      ref: REVIEW_BRANCH,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    const data = res.data;
    if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
      throw new GitHubRepoError(`Expected ${COORDINATION_PATH} on ${REVIEW_BRANCH}`);
    }
    return {
      coordination: parseCoordination(decodeBase64Utf8(String(data.content || ""))),
      blobSha: data.sha,
      branchSha: tip.sha,
      githubDateMs: githubNowMs(),
    };
  } catch (e) {
    if (statusOf(e) === 404) {
      return {
        coordination: {
        open: null,
        offerHold: null,
        leases: [],
      },
        blobSha: null,
        branchSha: tip.sha,
        githubDateMs: tip.dateMs,
      };
    }
    failClosed(e, `Cannot read ${COORDINATION_PATH}`);
  }
}

function isProtectedWrite(e: unknown): boolean {
  const status = statusOf(e);
  const message = String(
    (e as { message?: string })?.message ||
      (e as { response?: { data?: { message?: string } } }).response?.data
        ?.message ||
      ""
  ).toLowerCase();
  return (
    status === 403 ||
    message.includes("protected") ||
    message.includes("required status") ||
    message.includes("pull request")
  );
}

function isUncertainWrite(e: unknown): boolean {
  const status = statusOf(e);
  if (!status) return true;
  return status === 408 || status >= 500;
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function landReviewCommit(args: {
  auth: RepoAuth;
  commitSha: string;
  parentSha: string;
  message: string;
}): Promise<void> {
  const { auth, commitSha, parentSha, message } = args;
  const octokit = createOctokit(auth.token);
  try {
    await octokit.rest.git.updateRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `heads/${REVIEW_BRANCH}`,
      sha: commitSha,
      force: false,
    });
    return;
  } catch (e) {
    const status = statusOf(e);
    if (status === 409 || status === 422) throw e;
    if (!isProtectedWrite(e)) failClosed(e, `Cannot advance ${REVIEW_BRANCH}`);
  }

  const tempBranch = `tegria/review-pr-${Date.now().toString(36)}`;
  try {
    await octokit.rest.git.createRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `refs/heads/${tempBranch}`,
      sha: commitSha,
    });
    const pr = await createSyncPullRequest({
      token: auth.token,
      owner: auth.owner,
      repo: auth.repo,
      head: tempBranch,
      base: REVIEW_BRANCH,
      packageId: "review",
      title: message,
      body: "Temporary Tegria review PR — squash-merged automatically when clean.",
    });
    const tipBefore = await getBranchHead(
      auth.token,
      auth.owner,
      auth.repo,
      REVIEW_BRANCH
    );
    if (tipBefore !== parentSha) {
      await closePullRequest({
        token: auth.token,
        owner: auth.owner,
        repo: auth.repo,
        pullNumber: pr.number,
      }).catch(() => undefined);
      const conflict = new GitHubRepoError(
        "Review coordination changed before merge."
      );
      conflict.status = 409;
      throw conflict;
    }
    let merged = false;
    let delayMs = 400;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const mergeability = await getPullMergeability({
        token: auth.token,
        owner: auth.owner,
        repo: auth.repo,
        pullNumber: pr.number,
      });
      if (
        mergeability.mergeable === false ||
        mergeability.mergeableState === "dirty"
      ) {
        throw new GitHubRepoError("Review pull request is not mergeable.");
      }
      const attempt = await trySquashMergePullRequest({
        token: auth.token,
        owner: auth.owner,
        repo: auth.repo,
        pullNumber: pr.number,
        commitTitle: message,
      });
      if (attempt.ok) {
        merged = true;
        break;
      }
      if (!attempt.retryable) {
        throw new GitHubRepoError(attempt.message);
      }
      await sleepMs(delayMs);
      delayMs = Math.min(Math.round(delayMs * 1.4), 2000);
    }
    if (!merged) {
      throw new GitHubRepoError("Cannot merge the review pull request.");
    }
  } finally {
    await deleteBranch({
      token: auth.token,
      owner: auth.owner,
      repo: auth.repo,
      branch: tempBranch,
    }).catch(() => undefined);
  }
}

export async function updateCoordination(
  auth: RepoAuth,
  mutate: (
    current: Coordination,
    nowMs: number
  ) => Coordination | Promise<Coordination>
): Promise<CoordinationSnapshot> {
  await ensureReviewBranch(auth);
  for (let attempt = 0; attempt < 6; attempt++) {
    const snap = await readCoordination(auth);
    const next = await mutate(snap.coordination, snap.githubDateMs);
    const octokit = createOctokit(auth.token);
    try {
      const res = await octokit.rest.repos.createOrUpdateFileContents({
        owner: auth.owner,
        repo: auth.repo,
        path: COORDINATION_PATH,
        branch: REVIEW_BRANCH,
        message: "tegria: update review coordination",
        content: encodeBase64Utf8(serializeCoordination(next)),
        sha: snap.blobSha || undefined,
      });
      rememberGithubDate(res.headers);
      return {
        coordination: next,
        blobSha: res.data.content?.sha || snap.blobSha,
        branchSha: res.data.commit?.sha || snap.branchSha,
        githubDateMs: githubNowMs(),
      };
    } catch (e) {
      const status = statusOf(e);
      if (status === 409 || status === 422) continue;
      if (isProtectedWrite(e) && snap.branchSha) {
        try {
          await commitReviewFiles(
            auth,
            "tegria: update review coordination",
            () => [{ path: COORDINATION_PATH, content: serializeCoordination(next), encoding: "utf-8" }]
          );
          return await readCoordination(auth);
        } catch (inner) {
          const innerStatus = statusOf(inner);
          if (innerStatus === 409 || innerStatus === 422) continue;
          failClosed(inner, `Cannot update ${COORDINATION_PATH}`);
        }
      }
      failClosed(e, `Cannot update ${COORDINATION_PATH}`);
    }
  }
  throw new GitHubRepoError(
    "Review coordination changed too quickly. Try again."
  );
}

export type ReviewCommitPlan = {
  files: ArchiveFile[];
  coordination?: Coordination;
};

export async function commitReviewFiles(
  auth: RepoAuth,
  message: string,
  build:
    | ArchiveFile[]
    | ((
        current: Coordination,
        nowMs: number
      ) => ReviewCommitPlan | null | Promise<ReviewCommitPlan | null>),
  alreadyLanded?: () => Promise<boolean>
): Promise<string> {
  await ensureReviewBranch(auth);
  const octokit = createOctokit(auth.token);
  for (let attempt = 0; attempt < 6; attempt++) {
    const snap = await readCoordination(auth);
    const plan =
      typeof build === "function"
        ? await build(snap.coordination, snap.githubDateMs)
        : { files: build };
    if (!plan) {
      return snap.branchSha || "";
    }
    const files = [...plan.files];
    if (plan.coordination) {
      files.push({
        path: COORDINATION_PATH,
        content: serializeCoordination(plan.coordination),
        encoding: "utf-8",
      });
    }
    if (!files.length) return snap.branchSha || "";
    const parentSha = snap.branchSha
      ? snap.branchSha
      : await getBranchHead(auth.token, auth.owner, auth.repo, REVIEW_BRANCH);
    const entries: TreeEntryUpdate[] = [];
    for (const file of files) {
      try {
        const { data: blob } = await octokit.rest.git.createBlob({
          owner: auth.owner,
          repo: auth.repo,
          content: file.content,
          encoding: file.encoding,
        });
        entries.push({ path: file.path, blobSha: blob.sha });
      } catch (e) {
        failClosed(e, `Cannot create blob for ${file.path}`);
      }
    }
    const commitSha = await commitTreeOnParent({
      token: auth.token,
      owner: auth.owner,
      repo: auth.repo,
      parentSha,
      message,
      entries,
    });
    try {
      await landReviewCommit({ auth, commitSha, parentSha, message });
      return commitSha;
    } catch (e) {
      const status = statusOf(e);
      if (status === 409 || status === 422) continue;
      if (alreadyLanded && isUncertainWrite(e)) {
        if (await alreadyLanded()) {
          const tip = await getBranchHead(
            auth.token,
            auth.owner,
            auth.repo,
            REVIEW_BRANCH
          );
          return tip;
        }
      }
      if (status === 409 || status === 422) continue;
      failClosed(e, `Cannot advance ${REVIEW_BRANCH}`);
    }
  }
  throw new GitHubRepoError(
    "Review archive changed too quickly. Try again."
  );
}

export async function sha256OfArchiveFile(file: ArchiveFile): Promise<string> {
  const bytes =
    file.encoding === "base64"
      ? Uint8Array.from(atob(file.content.replace(/\n/g, "")), (c) =>
          c.charCodeAt(0)
        )
      : new TextEncoder().encode(file.content);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type ClosedRealization = {
  id: string;
  volumeRoot: string;
  realizedCommit: string;
  runId: string | null;
  tag: string | null;
  result: "happy" | "half-happy";
};

export async function listClosedRealizations(
  auth: RepoAuth
): Promise<ClosedRealization[]> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.repos.getContent({
      owner: auth.owner,
      repo: auth.repo,
      path: "tegria/realizations",
      ref: REVIEW_BRANCH,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    if (!Array.isArray(res.data)) return [];
    const out: ClosedRealization[] = [];
    for (const row of res.data) {
      if (row.type !== "dir") continue;
      const id = String(row.name || "").trim();
      if (!id) continue;
      const text = await readReviewFile(
        auth,
        `tegria/realizations/${id}/record.json`
      );
      if (!text) continue;
      try {
        const parsed = JSON.parse(text) as Partial<ClosedRealization>;
        out.push({
          id: String(parsed.id || id),
          volumeRoot: String(parsed.volumeRoot || ""),
          realizedCommit: String(parsed.realizedCommit || ""),
          runId: parsed.runId ? String(parsed.runId) : null,
          tag: parsed.tag ? String(parsed.tag) : null,
          result: parsed.result === "half-happy" ? "half-happy" : "happy",
        });
      } catch {
        /* skip a malformed closed record */
      }
    }
    return out;
  } catch (e) {
    if (statusOf(e) === 404) return [];
    failClosed(e, "Cannot list closed realizations");
  }
}

export async function listReviewDirectory(
  auth: RepoAuth,
  path: string
): Promise<string[]> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.repos.getContent({
      owner: auth.owner,
      repo: auth.repo,
      path,
      ref: REVIEW_BRANCH,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    if (!Array.isArray(res.data)) return [];
    return res.data
      .map((row) => String(row.path || row.name || ""))
      .filter(Boolean);
  } catch (e) {
    if (statusOf(e) === 404) return [];
    failClosed(e, `Cannot list ${path}`);
  }
}

/** Recurse nested review directories and return file paths only. */
export async function listReviewFilesRecursive(
  auth: RepoAuth,
  path: string
): Promise<string[]> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.repos.getContent({
      owner: auth.owner,
      repo: auth.repo,
      path,
      ref: REVIEW_BRANCH,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    if (!Array.isArray(res.data)) {
      const filePath = String(
        (res.data as { path?: string; type?: string }).path || path
      );
      return (res.data as { type?: string }).type === "file" ? [filePath] : [];
    }
    const out: string[] = [];
    for (const row of res.data) {
      const child = String(row.path || "");
      if (!child) continue;
      if (row.type === "dir") {
        out.push(...(await listReviewFilesRecursive(auth, child)));
      } else if (row.type === "file") {
        out.push(child);
      }
    }
    return out;
  } catch (e) {
    if (statusOf(e) === 404) return [];
    failClosed(e, `Cannot list ${path}`);
  }
}

export type ReviewBlob = {
  path: string;
  contentBase64: string;
  mediaType: string | null;
};

export async function readReviewBlob(
  auth: RepoAuth,
  path: string
): Promise<ReviewBlob | null> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.repos.getContent({
      owner: auth.owner,
      repo: auth.repo,
      path,
      ref: REVIEW_BRANCH,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    const data = res.data;
    if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
      return null;
    }
    const name = String(data.name || path);
    const mediaType = /\.(png)$/i.test(name)
      ? "image/png"
      : /\.(jpe?g)$/i.test(name)
        ? "image/jpeg"
        : /\.(gif)$/i.test(name)
          ? "image/gif"
          : /\.(webp)$/i.test(name)
            ? "image/webp"
            : /\.(svg)$/i.test(name)
              ? "image/svg+xml"
              : /\.(html?)$/i.test(name)
                ? "text/html"
                : /\.(json)$/i.test(name)
                  ? "application/json"
                  : /\.(txt|md|ya?ml|log)$/i.test(name)
                    ? "text/plain"
                    : null;
    return {
      path,
      contentBase64: String(data.content || "").replace(/\n/g, ""),
      mediaType,
    };
  } catch (e) {
    if (statusOf(e) === 404) return null;
    failClosed(e, `Cannot read ${path} on ${REVIEW_BRANCH}`);
  }
}

export function reviewBlobUrl(
  auth: RepoAuth,
  path: string
): string {
  return `https://github.com/${auth.owner}/${auth.repo}/blob/${REVIEW_BRANCH}/${path}`;
}

export async function ensureRealizationTag(
  auth: RepoAuth,
  id: string,
  commitSha: string
): Promise<string> {
  const tag = realizationTagName(id);
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.git.getRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `tags/${tag}`,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    if (res.data.object.sha !== commitSha) {
      throw new GitHubRepoError(
        `Realization tag ${tag} already points at a different commit.`
      );
    }
    return tag;
  } catch (e) {
    if (e instanceof GitHubRepoError) throw e;
    if (statusOf(e) !== 404) failClosed(e, `Cannot read tag ${tag}`);
  }
  try {
    await octokit.rest.git.createRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `refs/tags/${tag}`,
      sha: commitSha,
    });
    return tag;
  } catch (e) {
    try {
      const res = await octokit.rest.git.getRef({
        owner: auth.owner,
        repo: auth.repo,
        ref: `tags/${tag}`,
        headers: { "If-None-Match": "" },
      });
      if (res.data.object.sha === commitSha) return tag;
    } catch {
      /* fall through */
    }
    failClosed(e, `Cannot create tag ${tag}`);
  }
}

export async function deleteRealizationTagIfOwned(
  auth: RepoAuth,
  id: string,
  commitSha: string
): Promise<void> {
  const tag = realizationTagName(id);
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.git.getRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `tags/${tag}`,
      headers: { "If-None-Match": "" },
    });
    if (res.data.object.sha !== commitSha) return;
    await octokit.rest.git.deleteRef({
      owner: auth.owner,
      repo: auth.repo,
      ref: `tags/${tag}`,
    });
  } catch (e) {
    if (statusOf(e) === 404) return;
    failClosed(e, `Cannot remove tag ${tag}`);
  }
}

export async function readReviewFile(
  auth: RepoAuth,
  path: string
): Promise<string | null> {
  const octokit = createOctokit(auth.token);
  try {
    const res = await octokit.rest.repos.getContent({
      owner: auth.owner,
      repo: auth.repo,
      path,
      ref: REVIEW_BRANCH,
      headers: { "If-None-Match": "" },
    });
    rememberGithubDate(res.headers);
    const data = res.data;
    if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
      return null;
    }
    return decodeBase64Utf8(String(data.content || ""));
  } catch (e) {
    if (statusOf(e) === 404) return null;
    failClosed(e, `Cannot read ${path} on ${REVIEW_BRANCH}`);
  }
}

export async function listPrefixedBranches(
  auth: RepoAuth,
  prefix: string
): Promise<string[]> {
  const octokit = createOctokit(auth.token);
  try {
    const rows = await octokit.paginate(octokit.rest.repos.listBranches, {
      owner: auth.owner,
      repo: auth.repo,
      per_page: 100,
    });
    return rows
      .map((row) => String(row.name || ""))
      .filter((name) => name.startsWith(prefix));
  } catch (e) {
    failClosed(e, "Cannot list working branches");
  }
}

export async function compareHasUnsharedOsng(
  auth: RepoAuth,
  base: string,
  head: string
): Promise<boolean> {
  const octokit = createOctokit(auth.token);
  try {
    const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
      owner: auth.owner,
      repo: auth.repo,
      basehead: `${base}...${head}`,
      headers: { "If-None-Match": "" },
    });
    const files = data.files || [];
    if (files.length >= 300) {
      throw new GitHubRepoError(
        "Working-branch comparison was truncated. The garden was left unchanged."
      );
    }
    return files.some((file) => {
      const path = String(file.filename || "");
      if (path.includes("/")) return false;
      return path === "manifest.json" || /\.osn\.ya?ml$/i.test(path);
    });
  } catch (e) {
    if (e instanceof GitHubRepoError) throw e;
    failClosed(e, `Cannot compare ${base}...${head}`);
  }
}
