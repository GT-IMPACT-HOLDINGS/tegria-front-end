/**
 * Station runtime for team Realize: leases, quiet offer, start, catch-up,
 * attestation, and display-only polling. GitHub is always re-read at the
 * moment of an edit, Sync, or team-review start.
 */

import { packFromEnvelope } from "../gtihClient";
import { finiteGithubId } from "./osngPackageCodec";
import {
  getGardenBinding,
  listGardenBindings,
  type GitGardenBinding,
} from "./gardenBindings";
import {
  forceUpdateWorkingBranch,
  getBranchHead,
  loadPackageRepo,
  volumeFromLoaded,
} from "./githubPackageRepo";
import {
  getStoredIdentity,
  getStoredPat,
  refreshIdentity,
  type GitHubIdentity,
} from "./githubPatAuth";
import {
  CATCH_UP_SYNC_MESSAGE,
  EDIT_EXPIRED_MESSAGE,
  EDITION_BLOCK_MESSAGE,
  LEASE_RENEW_MS,
  REVIEW_POLL_MS,
  SYNC_WAIT_HOVER,
  TEAM_LOAD_LINE,
  TEAM_PIN_LINE,
  TEAM_RESERVE_LINE,
  TEAM_UNSHARED_LINE,
  activeLeases,
  commitReviewFiles,
  compareHasUnsharedOsng,
  deleteRealizationTagIfOwned,
  ensureRealizationTag,
  heartbeatExpired,
  leaseExpired,
  liveOfferHold,
  offerHoldBlockMessage,
  listClosedRealizations,
  listPrefixedBranches,
  listReviewFilesRecursive,
  readCoordination,
  readReviewBlob,
  readReviewFile,
  readReviewTipConditional,
  reviewBlobUrl,
  sha256OfArchiveFile,
  updateCoordination,
  type ArchiveFile,
  type ClosedRealization,
  type Coordination,
  type OfferHold,
  type OpenReview,
  type RepoAuth,
  type RequiredEvidence,
  type TeamLease,
} from "./teamReviewRepo";

export type TeamReviewView = {
  gardenId: string;
  coordination: Coordination;
  offer: boolean;
  githubDateMs: number;
};

export type AttestVerdict = "approve" | "reject";

export type LandedVerdict = {
  osnId: string;
  evidenceId: string;
  verdict: AttestVerdict;
};

type GardenRuntime = {
  gardenId: string;
  coordination: Coordination;
  offer: boolean;
  etag: string | null;
  githubDateMs: number;
  editSessionId: string | null;
  expiredEditSessionId: string | null;
  syncSessionId: string | null;
  offerHoldSessionId: string | null;
  preEditPackJson: string | null;
  preEditCommit: string | null;
  sessionWrote: boolean;
  teamSamplesReady: boolean;
};

const gardens = new Map<string, GardenRuntime>();
const listeners = new Set<() => void>();
const unpublished = new Map<string, Record<string, AttestVerdict>>();
let pollTimer: number | null = null;
let renewTimer: number | null = null;
let heartbeatTimer: number | null = null;
let visibilityBound = false;

export const teamReviewMetrics = {
  editStartDelayMs: [] as number[],
  githubRequests: 0,
  notModified: 0,
  conflicts: 0,
  rateLimited: 0,
};

function notify(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

export function subscribeTeamReview(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function authFor(binding: GitGardenBinding): RepoAuth {
  const token = getStoredPat();
  if (!token) throw new Error("No GitHub PAT stored.");
  return { token, owner: binding.owner, repo: binding.repo };
}

function runtimeFor(gardenId: string): GardenRuntime {
  const existing = gardens.get(gardenId);
  if (existing) return existing;
  const created: GardenRuntime = {
    gardenId,
    coordination: { open: null, offerHold: null, leases: [] },
    offer: false,
    etag: null,
    githubDateMs: Date.now(),
    editSessionId: null,
    expiredEditSessionId: null,
    syncSessionId: null,
    offerHoldSessionId: null,
    preEditPackJson: null,
    preEditCommit: null,
    sessionWrote: false,
    teamSamplesReady: false,
  };
  gardens.set(gardenId, created);
  return created;
}

export function getTeamReviewView(gardenId: string): TeamReviewView {
  const rt = runtimeFor(gardenId);
  return {
    gardenId,
    coordination: rt.coordination,
    offer: rt.offer,
    githubDateMs: rt.githubDateMs,
  };
}

async function clearOwnedOfferHold(gardenId: string): Promise<void> {
  const binding = getGardenBinding(gardenId);
  const rt = runtimeFor(gardenId);
  const sessionId = rt.offerHoldSessionId;
  rt.offer = false;
  rt.offerHoldSessionId = null;
  notify();
  if (!binding || !sessionId) return;
  try {
    await updateCoordination(authFor(binding), (current, now) => {
      const pruned = pruneCoordination(current, now);
      const hold = liveOfferHold(pruned, now);
      if (!hold || hold.sessionId !== sessionId) return pruned;
      return { ...pruned, offerHold: null };
    });
  } catch {
    /* expiry will clear a stuck hold */
  } finally {
    await refreshGarden(gardenId).catch(() => undefined);
  }
}

export async function dropTeamOffer(gardenId: string): Promise<void> {
  await clearOwnedOfferHold(gardenId);
}

export async function dropAllTeamOffers(): Promise<void> {
  const ids = [...gardens.keys()];
  for (const gardenId of ids) {
    await clearOwnedOfferHold(gardenId);
  }
}

function newSessionId(): string {
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function pruneCoordination(coord: Coordination, nowMs: number): Coordination {
  let open = coord.open;
  if (open && heartbeatExpired(open, nowMs)) open = null;
  return {
    open,
    offerHold: liveOfferHold(coord, nowMs),
    leases: coord.leases.filter((lease) => !leaseExpired(lease, nowMs)),
  };
}

function gardenIsQuiet(
  coord: Coordination,
  nowMs: number,
  unshared: boolean
): boolean {
  return (
    !coord.open &&
    !liveOfferHold(coord, nowMs) &&
    activeLeases(coord, nowMs).length === 0 &&
    !unshared
  );
}

function dropLocalOfferIfHoldLost(rt: GardenRuntime): void {
  if (!rt.offer) return;
  const hold = liveOfferHold(rt.coordination, rt.githubDateMs);
  if (hold && hold.sessionId === rt.offerHoldSessionId) return;
  rt.offer = false;
  rt.offerHoldSessionId = null;
}

function userOwes(
  open: OpenReview | null,
  ownerId: number,
  attested: Set<number>
): boolean {
  if (!open) return false;
  if (!open.requiredOwners.includes(ownerId)) return false;
  return !attested.has(ownerId);
}

async function refreshGarden(gardenId: string): Promise<GardenRuntime> {
  const binding = getGardenBinding(gardenId);
  const rt = runtimeFor(gardenId);
  if (!binding) return rt;
  teamReviewMetrics.githubRequests += 1;
  const snap = await readCoordination(authFor(binding));
  const expiredBuild =
    snap.coordination.open &&
    heartbeatExpired(snap.coordination.open, snap.githubDateMs)
      ? snap.coordination.open
      : null;
  const pruned = pruneCoordination(snap.coordination, snap.githubDateMs);
  if (
    pruned.open !== snap.coordination.open ||
    Boolean(pruned.offerHold) !== Boolean(snap.coordination.offerHold) ||
    pruned.leases.length !== snap.coordination.leases.length
  ) {
    try {
      if (expiredBuild?.realizedCommit) {
        await deleteRealizationTagIfOwned(
          authFor(binding),
          expiredBuild.id,
          expiredBuild.realizedCommit
        );
      }
      const written = await updateCoordination(authFor(binding), (current, now) =>
        pruneCoordination(current, now)
      );
      rt.coordination = written.coordination;
      rt.githubDateMs = written.githubDateMs;
    } catch {
      rt.coordination = pruned;
      rt.githubDateMs = snap.githubDateMs;
    }
  } else {
    rt.coordination = snap.coordination;
    rt.githubDateMs = snap.githubDateMs;
  }
  if (!rt.coordination.open) rt.teamSamplesReady = false;
  dropLocalOfferIfHoldLost(rt);
  notify();
  return rt;
}

export async function gardenHasUnsharedOsng(
  binding: GitGardenBinding
): Promise<boolean> {
  const auth = authFor(binding);
  const defaultBranch = binding.defaultBranch || "main";
  const branches = await listPrefixedBranches(auth, "tegria/osng-");
  for (const branch of branches) {
    teamReviewMetrics.githubRequests += 1;
    if (await compareHasUnsharedOsng(auth, defaultBranch, branch)) return true;
  }
  return false;
}

/** Catch-up cares only about this station’s working branch. */
export async function workingBranchHasUnsharedOsng(
  binding: GitGardenBinding
): Promise<boolean> {
  const workingBranch = binding.workingBranch;
  if (!workingBranch) return false;
  teamReviewMetrics.githubRequests += 1;
  return compareHasUnsharedOsng(
    authFor(binding),
    binding.defaultBranch || "main",
    workingBranch
  );
}

export async function evaluateQuietOffer(gardenId: string): Promise<boolean> {
  const binding = getGardenBinding(gardenId);
  if (!binding) return false;
  const rt = await refreshGarden(gardenId);
  const now = rt.githubDateMs;
  const unshared = await gardenHasUnsharedOsng(binding);
  if (!gardenIsQuiet(rt.coordination, now, unshared)) {
    rt.offer = false;
    rt.offerHoldSessionId = null;
    notify();
    return false;
  }
  try {
    const me = await identityOrThrow();
    const sessionId = newSessionId();
    await updateCoordination(authFor(binding), async (current, stamp) => {
      const pruned = pruneCoordination(current, stamp);
      const stillUnshared = await gardenHasUnsharedOsng(binding);
      if (!gardenIsQuiet(pruned, stamp, stillUnshared)) {
        throw new Error("The garden is no longer quiet.");
      }
      const hold: OfferHold = {
        sessionId,
        ownerGithubId: me.id,
        ownerLogin: me.login,
        renewedAt: new Date(stamp).toISOString(),
      };
      return { ...pruned, offerHold: hold };
    });
    rt.offerHoldSessionId = sessionId;
    rt.offer = true;
    startRenewLoop();
    await refreshGarden(gardenId);
    if (!rt.offer) return false;
    notify();
    return true;
  } catch {
    if (rt.offerHoldSessionId) {
      await clearOwnedOfferHold(gardenId);
    } else {
      rt.offer = false;
      notify();
    }
    return false;
  }
}

async function identityOrThrow(): Promise<GitHubIdentity> {
  const cached = getStoredIdentity();
  if (cached) return cached;
  const refreshed = await refreshIdentity();
  if (!refreshed) throw new Error("GitHub identity is not available.");
  return refreshed;
}

const attestedCache = new Map<string, Set<number>>();
const landedCache = new Map<string, LandedVerdict[]>();

export function attestedOwners(gardenId: string): Set<number> {
  return attestedCache.get(gardenId) || new Set();
}

export function landedVerdicts(gardenId: string): LandedVerdict[] {
  return landedCache.get(gardenId) || [];
}

export async function refreshAttestations(gardenId: string): Promise<Set<number>> {
  const binding = getGardenBinding(gardenId);
  const open = runtimeFor(gardenId).coordination.open;
  const found = new Set<number>();
  const landed: LandedVerdict[] = [];
  if (!binding || !open) {
    attestedCache.set(gardenId, found);
    landedCache.set(gardenId, landed);
    return found;
  }
  const auth = authFor(binding);
  for (const ownerId of open.requiredOwners) {
    const text = await readReviewFile(
      auth,
      `tegria/realizations/${open.id}/attestations/${ownerId}.json`
    );
    if (!text) continue;
    found.add(ownerId);
    try {
      const parsed = JSON.parse(text) as {
        verdicts?: Array<{
          osn_id?: string;
          evidence_id?: string;
          verdict?: string;
        }>;
      };
      for (const row of parsed.verdicts || []) {
        const verdict = row.verdict === "reject" ? "reject" : "approve";
        landed.push({
          osnId: String(row.osn_id || ""),
          evidenceId: String(row.evidence_id || ""),
          verdict,
        });
      }
    } catch {
      /* keep owner as attested even if a row is malformed */
    }
  }
  attestedCache.set(gardenId, found);
  landedCache.set(gardenId, landed);
  notify();
  return found;
}

export function currentUserOwesAttestation(gardenId: string): boolean {
  const me = getStoredIdentity();
  const open = runtimeFor(gardenId).coordination.open;
  if (!me || !open) return false;
  return userOwes(open, me.id, attestedOwners(gardenId));
}

export function syncClosedForCurrentUser(gardenId: string): boolean {
  const open = runtimeFor(gardenId).coordination.open;
  if (!open) return false;
  return !currentUserOwesAttestation(gardenId);
}

async function workingBranchTip(binding: GitGardenBinding): Promise<string | null> {
  if (!binding.workingBranch) return null;
  try {
    return await getBranchHead(
      getStoredPat() || "",
      binding.owner,
      binding.repo,
      binding.workingBranch
    );
  } catch {
    return null;
  }
}

export async function workingBranchMatchesRealized(
  gardenId: string
): Promise<boolean> {
  const binding = getGardenBinding(gardenId);
  const open = runtimeFor(gardenId).coordination.open;
  if (!binding || !open?.realizedCommit) return false;
  const tip = await workingBranchTip(binding);
  if (!tip) {
    try {
      const defaultTip = await getBranchHead(
        getStoredPat() || "",
        binding.owner,
        binding.repo,
        binding.defaultBranch || "main"
      );
      return defaultTip === open.realizedCommit;
    } catch {
      return false;
    }
  }
  return tip === open.realizedCommit;
}

export async function cockpitPackIsRealized(args: {
  gardenId: string;
  packRoot: string | null | undefined;
  packLoadedCommit: string | null | undefined;
}): Promise<boolean> {
  const open = runtimeFor(args.gardenId).coordination.open;
  if (!open?.realizedCommit) return false;
  if (String(args.packRoot || "").trim() !== open.volumeRoot) return false;
  if (String(args.packLoadedCommit || "").trim() !== open.realizedCommit) {
    return false;
  }
  return workingBranchMatchesRealized(args.gardenId);
}

export async function beginEditSession(
  gardenId: string,
  preEditPackJson?: string | null
): Promise<{ ok: true } | { ok: false; message: string }> {
  const started = performance.now();
  const binding = getGardenBinding(gardenId);
  if (!binding) return { ok: false, message: "Garden is not connected." };
  const rt = runtimeFor(gardenId);
  if (rt.editSessionId) return { ok: true };
  try {
    const me = await identityOrThrow();
    await refreshGarden(gardenId);
    await refreshAttestations(gardenId);
    if (currentUserOwesAttestation(gardenId)) {
      return { ok: false, message: EDITION_BLOCK_MESSAGE };
    }
    const hold = liveOfferHold(runtimeFor(gardenId).coordination, runtimeFor(gardenId).githubDateMs);
    if (hold) {
      return { ok: false, message: offerHoldBlockMessage(hold.ownerLogin) };
    }
    const sessionId = newSessionId();
    const tip = await workingBranchTip(binding);
    const attested = attestedOwners(gardenId);
    await updateCoordination(authFor(binding), (current, now) => {
      const pruned = pruneCoordination(current, now);
      if (userOwes(pruned.open, me.id, attested)) {
        throw new Error(EDITION_BLOCK_MESSAGE);
      }
      const liveHold = liveOfferHold(pruned, now);
      if (liveHold) {
        throw new Error(offerHoldBlockMessage(liveHold.ownerLogin));
      }
      const mine = pruned.leases.find(
        (lease) =>
          lease.kind === "edit" &&
          lease.ownerGithubId === me.id &&
          !leaseExpired(lease, now)
      );
      if (mine) {
        rt.editSessionId = mine.sessionId;
        return pruned;
      }
      const lease: TeamLease = {
        sessionId,
        kind: "edit",
        ownerGithubId: me.id,
        ownerLogin: me.login,
        workingBranch: binding.workingBranch,
        preSessionCommit: tip,
        renewedAt: new Date(now).toISOString(),
      };
      rt.editSessionId = sessionId;
      return { ...pruned, leases: [...pruned.leases, lease] };
    });
    rt.preEditPackJson = preEditPackJson ?? rt.preEditPackJson;
    rt.preEditCommit = tip;
    rt.sessionWrote = false;
    rt.expiredEditSessionId = null;
    teamReviewMetrics.editStartDelayMs.push(performance.now() - started);
    startRenewLoop();
    await refreshGarden(gardenId);
    return { ok: true };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/rate-limited|unreachable|conflict/i.test(message)) {
      teamReviewMetrics.rateLimited += /rate-limited|unreachable/i.test(message)
        ? 1
        : 0;
      teamReviewMetrics.conflicts += /conflict/i.test(message) ? 1 : 0;
    }
    return {
      ok: false,
      message:
        message ||
        "GitHub is unreachable or rate-limited. The displayed OSNG was left unchanged.",
    };
  }
}

export async function endEditSession(gardenId: string): Promise<void> {
  const binding = getGardenBinding(gardenId);
  const rt = runtimeFor(gardenId);
  const sessionId = rt.editSessionId;
  if (!binding || !sessionId) return;
  try {
    await updateCoordination(authFor(binding), (current, now) => {
      const pruned = pruneCoordination(current, now);
      return {
        ...pruned,
        leases: pruned.leases.filter((lease) => lease.sessionId !== sessionId),
      };
    });
    rt.editSessionId = null;
    rt.preEditPackJson = null;
    rt.preEditCommit = null;
    rt.sessionWrote = false;
    rt.expiredEditSessionId = null;
  } catch {
    /* keep the lease if coordination cannot be updated */
  } finally {
    await refreshGarden(gardenId).catch(() => undefined);
  }
}

export function editSessionId(gardenId: string): string | null {
  return runtimeFor(gardenId).editSessionId;
}

export function expiredEditSessionId(gardenId: string): string | null {
  return runtimeFor(gardenId).expiredEditSessionId;
}

export function markSessionWrote(gardenId: string): void {
  runtimeFor(gardenId).sessionWrote = true;
}

/** Late quiet/graph commits are rejected once their session is no longer live. */
export async function assertCommitSession(
  gardenId: string,
  sessionId: string | null
): Promise<boolean> {
  const rt = runtimeFor(gardenId);
  if (sessionId && rt.expiredEditSessionId === sessionId) return false;
  if (rt.expiredEditSessionId && !rt.editSessionId) return false;
  if (!sessionId) return !rt.expiredEditSessionId;
  if (rt.editSessionId !== sessionId) return false;
  return assertEditLeaseAlive(gardenId);
}

export function preEditPackJson(gardenId: string): string | null {
  return runtimeFor(gardenId).preEditPackJson;
}

export async function recoverExpiredEditSession(
  gardenId: string
): Promise<string | null> {
  const binding = getGardenBinding(gardenId);
  const rt = runtimeFor(gardenId);
  const packJson = rt.preEditPackJson;
  const preCommit = rt.preEditCommit;
  const wrote = rt.sessionWrote;
  if (rt.editSessionId) rt.expiredEditSessionId = rt.editSessionId;
  rt.editSessionId = null;
  if (wrote && binding?.workingBranch && preCommit) {
    try {
      const tip = await workingBranchTip(binding);
      if (tip && tip !== preCommit) {
        await forceUpdateWorkingBranch({
          token: getStoredPat() || "",
          owner: binding.owner,
          repo: binding.repo,
          branch: binding.workingBranch,
          defaultBranch: binding.defaultBranch || "main",
          sha: preCommit,
        });
      }
    } catch {
      /* restore pack in memory even if the branch reset fails */
    }
  }
  rt.preEditPackJson = null;
  rt.preEditCommit = null;
  rt.sessionWrote = false;
  rt.expiredEditSessionId = null;
  return packJson;
}

export async function assertEditLeaseAlive(
  gardenId: string
): Promise<boolean> {
  const binding = getGardenBinding(gardenId);
  const sessionId = runtimeFor(gardenId).editSessionId;
  if (!binding || !sessionId) return false;
  const snap = await readCoordination(authFor(binding));
  const lease = snap.coordination.leases.find((row) => row.sessionId === sessionId);
  if (!lease || leaseExpired(lease, snap.githubDateMs)) return false;
  return true;
}

export async function assertSyncLeaseAlive(
  gardenId: string
): Promise<boolean> {
  const binding = getGardenBinding(gardenId);
  const sessionId = runtimeFor(gardenId).syncSessionId;
  if (!binding || !sessionId) return false;
  const snap = await readCoordination(authFor(binding));
  const lease = snap.coordination.leases.find((row) => row.sessionId === sessionId);
  if (!lease || leaseExpired(lease, snap.githubDateMs)) return false;
  return true;
}

export async function withSyncLease<T>(
  gardenId: string,
  run: () => Promise<T>
): Promise<T> {
  const binding = getGardenBinding(gardenId);
  if (!binding) throw new Error("Garden is not connected.");
  const me = await identityOrThrow();
  const rt = runtimeFor(gardenId);
  await refreshGarden(gardenId);
  await refreshAttestations(gardenId);
  const open = runtimeFor(gardenId).coordination.open;
  if (open && !currentUserOwesAttestation(gardenId)) {
    throw new Error(SYNC_WAIT_HOVER);
  }
  const hold = liveOfferHold(
    runtimeFor(gardenId).coordination,
    runtimeFor(gardenId).githubDateMs
  );
  if (hold) {
    throw new Error(offerHoldBlockMessage(hold.ownerLogin));
  }
  const sessionId = newSessionId();
  const tip = await workingBranchTip(binding);
  const attested = attestedOwners(gardenId);
  await updateCoordination(authFor(binding), (current, now) => {
    const pruned = pruneCoordination(current, now);
    if (pruned.open && !userOwes(pruned.open, me.id, attested)) {
      throw new Error(SYNC_WAIT_HOVER);
    }
    const liveHold = liveOfferHold(pruned, now);
    if (liveHold) {
      throw new Error(offerHoldBlockMessage(liveHold.ownerLogin));
    }
    const lease: TeamLease = {
      sessionId,
      kind: "sync",
      ownerGithubId: me.id,
      ownerLogin: me.login,
      workingBranch: binding.workingBranch,
      preSessionCommit: tip,
      renewedAt: new Date(now).toISOString(),
    };
    return { ...pruned, leases: [...pruned.leases, lease] };
  });
  rt.syncSessionId = sessionId;
  startRenewLoop();
  try {
    return await run();
  } finally {
    try {
      await updateCoordination(authFor(binding), (current, now) => {
        const pruned = pruneCoordination(current, now);
        return {
          ...pruned,
          leases: pruned.leases.filter((lease) => lease.sessionId !== sessionId),
        };
      });
    } catch {
      /* lease expiry will clear a stuck sync lease */
    }
    rt.syncSessionId = null;
    await refreshGarden(gardenId);
  }
}

export async function catchUpToRealizedCommit(
  gardenId: string
): Promise<{ pulled: boolean; message: string }> {
  const binding = getGardenBinding(gardenId);
  if (!binding) throw new Error("Garden is not connected.");
  const open = (await refreshGarden(gardenId)).coordination.open;
  if (!open) throw new Error("No team review is open.");
  if (!open.realizedCommit) {
    throw new Error("The realized commit is not recorded yet.");
  }
  await refreshAttestations(gardenId);
  if (!currentUserOwesAttestation(gardenId)) {
    throw new Error(SYNC_WAIT_HOVER);
  }
  if (await workingBranchHasUnsharedOsng(binding)) {
    throw new Error(
      "This working branch has unshared OSNG changes. Catch-up was refused."
    );
  }
  const workingBranch = binding.workingBranch;
  if (!workingBranch) {
    return { pulled: true, message: CATCH_UP_SYNC_MESSAGE };
  }
  const tip = await getBranchHead(
    getStoredPat() || "",
    binding.owner,
    binding.repo,
    workingBranch
  );
  if (tip === open.realizedCommit) {
    return { pulled: false, message: "Already on the realized OSNG." };
  }
  await forceUpdateWorkingBranch({
    token: getStoredPat() || "",
    owner: binding.owner,
    repo: binding.repo,
    branch: workingBranch,
    defaultBranch: binding.defaultBranch || "main",
    sha: open.realizedCommit,
  });
  return { pulled: true, message: "Pulled the realized OSNG." };
}

function volumeEvidence(
  nodes: Array<Record<string, unknown>>,
  osnIds: string[]
): { owners: number[]; evidence: RequiredEvidence[]; unowned: boolean } {
  const wanted = new Set(osnIds);
  const owners = new Set<number>();
  const evidence: RequiredEvidence[] = [];
  let unowned = false;
  for (const node of nodes) {
    const osnId = String(node.id || "").trim();
    if (!wanted.has(osnId)) continue;
    const ownerId = finiteGithubId(node.owner_github_id);
    if (ownerId == null) {
      unowned = true;
      continue;
    }
    owners.add(ownerId);
    const rows = Array.isArray(node.success_evidences) ? node.success_evidences : [];
    if (!rows.length) {
      evidence.push({ osnId, evidenceId: `${osnId}:default`, ownerGithubId: ownerId });
      continue;
    }
    for (const row of rows) {
      const evidenceId = String(
        (row as { evidence_id?: unknown })?.evidence_id || `${osnId}:evidence`
      );
      evidence.push({ osnId, evidenceId, ownerGithubId: ownerId });
    }
  }
  return { owners: [...owners], evidence, unowned };
}

export async function startTeamReview(args: {
  gardenId: string;
  volumeRoot: string;
  onProgress?: (message: string) => void;
}): Promise<
  | { ok: true; open: OpenReview; packJson: string }
  | { ok: false; message: string }
> {
  const binding = getGardenBinding(args.gardenId);
  if (!binding) return { ok: false, message: "Garden is not connected." };
  const report = (message: string) => {
    args.onProgress?.(message);
  };
  try {
    report(TEAM_RESERVE_LINE);
    const me = await identityOrThrow();
    const rt = await refreshGarden(args.gardenId);
    const now = rt.githubDateMs;
    const hold = liveOfferHold(rt.coordination, now);
    if (
      !hold ||
      hold.ownerGithubId !== me.id ||
      hold.sessionId !== rt.offerHoldSessionId
    ) {
      return {
        ok: false,
        message: "The team Realize offer is no longer held.",
      };
    }
    if (rt.coordination.open) {
      return { ok: false, message: "A team review is already open." };
    }
    const loaded = await loadPackageRepo(
      getStoredPat() || "",
      binding.owner,
      binding.repo,
      binding.defaultBranch || "main"
    );
    const envelope = volumeFromLoaded(loaded, args.volumeRoot);
    const pack = packFromEnvelope(envelope);
    if (!pack) return { ok: false, message: "Volume envelope was empty." };
    const info = volumeEvidence(
      pack.nodes as Array<Record<string, unknown>>,
      pack.nodes.map((n) => String(n.id || ""))
    );
    if (info.unowned) {
      return {
        ok: false,
        message: "Team Realize needs every OSN in the volume to have an owner.",
      };
    }
    const id = `r-${Date.now().toString(36)}`;
    await updateCoordination(authFor(binding), (current, stamp) => {
      const pruned = pruneCoordination(current, stamp);
      const liveHold = liveOfferHold(pruned, stamp);
      if (
        !liveHold ||
        liveHold.ownerGithubId !== me.id ||
        liveHold.sessionId !== rt.offerHoldSessionId
      ) {
        throw new Error("The team Realize offer is no longer held.");
      }
      if (pruned.open) throw new Error("A team review is already open.");
      const open: OpenReview = {
        id,
        volumeRoot: args.volumeRoot,
        status: "building",
        realizedCommit: "",
        initiatingOwnerId: me.id,
        initiatingLogin: me.login,
        heartbeatAt: new Date(stamp).toISOString(),
        runId: null,
        label: id,
        tag: null,
        requiredOwners: info.owners,
        requiredEvidence: info.evidence,
        copyStatus: "none",
      };
      return { ...pruned, open, offerHold: null };
    });
    rt.offer = false;
    rt.offerHoldSessionId = null;
    try {
      report(TEAM_UNSHARED_LINE);
      if (await gardenHasUnsharedOsng(binding)) {
        await clearFailedTeamBuild(args.gardenId, id);
        return {
          ok: false,
          message: "Unshared OSNG changes appeared. Team Realize did not start.",
        };
      }
      report(TEAM_PIN_LINE);
      const realizedCommit = await getBranchHead(
        getStoredPat() || "",
        binding.owner,
        binding.repo,
        binding.defaultBranch || "main"
      );
      await updateCoordination(authFor(binding), (current, stamp) => {
        if (!current.open || current.open.id !== id) return current;
        return {
          ...current,
          open: {
            ...current.open,
            realizedCommit,
            heartbeatAt: new Date(stamp).toISOString(),
          },
        };
      });
      report(TEAM_LOAD_LINE);
      const pinned = await loadPackageRepo(
        getStoredPat() || "",
        binding.owner,
        binding.repo,
        realizedCommit
      );
      const pinnedPack = packFromEnvelope(
        volumeFromLoaded(pinned, args.volumeRoot)
      );
      if (!pinnedPack) {
        throw new Error("Could not load the realized volume.");
      }
      runtimeFor(args.gardenId).offer = false;
      startHeartbeat(args.gardenId, id);
      const refreshed = await refreshGarden(args.gardenId);
      const open = refreshed.coordination.open;
      if (!open || open.id !== id || !open.realizedCommit) {
        throw new Error("The team review reservation was lost.");
      }
      return {
        ok: true,
        open,
        packJson: JSON.stringify(pinnedPack),
      };
    } catch (inner) {
      await clearFailedTeamBuild(args.gardenId, id).catch(() => undefined);
      throw inner;
    }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

async function beat(gardenId: string, reviewId: string): Promise<void> {
  const binding = getGardenBinding(gardenId);
  if (!binding) return;
  await updateCoordination(authFor(binding), (current, now) => {
    if (!current.open || current.open.id !== reviewId) return current;
    if (current.open.status !== "building") return current;
    return {
      ...current,
      open: { ...current.open, heartbeatAt: new Date(now).toISOString() },
    };
  });
}

function startHeartbeat(gardenId: string, reviewId: string): void {
  if (heartbeatTimer != null) window.clearInterval(heartbeatTimer);
  heartbeatTimer = window.setInterval(() => {
    void beat(gardenId, reviewId);
  }, LEASE_RENEW_MS);
}

export function stopHeartbeat(): void {
  if (heartbeatTimer != null) window.clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

export async function publishTeamReviewReady(args: {
  gardenId: string;
  reviewId: string;
  runId: string;
}): Promise<void> {
  const binding = getGardenBinding(args.gardenId);
  if (!binding) throw new Error("Garden is not connected.");
  const snap = await readCoordination(authFor(binding));
  const open = snap.coordination.open;
  if (!open || open.id !== args.reviewId || open.status !== "building") {
    throw new Error("The team build is no longer current.");
  }
  const tag = await ensureRealizationTag(
    authFor(binding),
    open.id,
    open.realizedCommit
  );
  await updateCoordination(authFor(binding), (current) => {
    if (!current.open || current.open.id !== args.reviewId) return current;
    return {
      ...current,
      open: {
        ...current.open,
        status: "review",
        runId: args.runId,
        tag,
      },
    };
  });
  stopHeartbeat();
  runtimeFor(args.gardenId).teamSamplesReady = true;
  await refreshGarden(args.gardenId);
}

export async function clearFailedTeamBuild(
  gardenId: string,
  reviewId: string
): Promise<void> {
  const binding = getGardenBinding(gardenId);
  if (!binding) return;
  const snap = await readCoordination(authFor(binding));
  const open = snap.coordination.open;
  if (open?.id === reviewId && open.realizedCommit) {
    await deleteRealizationTagIfOwned(
      authFor(binding),
      reviewId,
      open.realizedCommit
    );
  }
  await updateCoordination(authFor(binding), (current) => ({
    ...current,
    open: current.open?.id === reviewId ? null : current.open,
  }));
  stopHeartbeat();
  await refreshGarden(gardenId);
}

export function unpublishedVerdicts(
  gardenId: string
): Record<string, AttestVerdict> {
  return unpublished.get(gardenId) || {};
}

export function setUnpublishedVerdict(
  gardenId: string,
  evidenceKey: string,
  verdict: AttestVerdict
): void {
  const current = { ...(unpublished.get(gardenId) || {}) };
  if (current[evidenceKey]) return;
  current[evidenceKey] = verdict;
  unpublished.set(gardenId, current);
  notify();
}

export function clearUnpublishedVerdicts(gardenId: string): void {
  unpublished.delete(gardenId);
}

export function evidenceKey(osnId: string, evidenceId: string): string {
  return `${osnId}::${evidenceId}`;
}

async function fetchAsArchive(
  url: string,
  path: string
): Promise<ArchiveFile> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Cannot fetch ${path}`);
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return { path, content: btoa(binary), encoding: "base64" };
}

function verdictFor(
  verdicts: Record<string, AttestVerdict>,
  row: RequiredEvidence
): AttestVerdict | undefined {
  return verdicts[evidenceKey(row.osnId, row.evidenceId)];
}

async function happyFromLanded(
  auth: RepoAuth,
  open: OpenReview
): Promise<boolean> {
  for (const ownerId of open.requiredOwners) {
    const text = await readReviewFile(
      auth,
      `tegria/realizations/${open.id}/attestations/${ownerId}.json`
    );
    if (!text) return false;
    const parsed = JSON.parse(text) as {
      verdicts?: Array<{ verdict?: string }>;
    };
    if ((parsed.verdicts || []).some((row) => row.verdict !== "approve")) {
      return false;
    }
  }
  return true;
}

async function archiveAlreadyCopied(
  auth: RepoAuth,
  open: OpenReview
): Promise<boolean> {
  if (open.copyStatus === "copied") return true;
  const inventory = await readReviewFile(
    auth,
    `tegria/realizations/${open.id}/inventory.json`
  );
  if (inventory) return true;
  for (const ownerId of open.requiredOwners) {
    const text = await readReviewFile(
      auth,
      `tegria/realizations/${open.id}/attestations/${ownerId}.json`
    );
    if (text) return true;
  }
  return false;
}

async function attestedOwnerIds(
  auth: RepoAuth,
  open: OpenReview
): Promise<Set<number>> {
  const found = new Set<number>();
  for (const ownerId of open.requiredOwners) {
    const text = await readReviewFile(
      auth,
      `tegria/realizations/${open.id}/attestations/${ownerId}.json`
    );
    if (text) found.add(ownerId);
  }
  return found;
}

async function inventoryFromArchive(
  auth: RepoAuth,
  reviewId: string
): Promise<Array<{ path: string; sha256: string }>> {
  const text = await readReviewFile(
    auth,
    `tegria/realizations/${reviewId}/inventory.json`
  );
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as {
      files?: Array<{ path?: string; sha256?: string }>;
    };
    return (parsed.files || [])
      .map((row) => ({
        path: String(row.path || ""),
        sha256: String(row.sha256 || ""),
      }))
      .filter((row) => row.path);
  } catch {
    return [];
  }
}

async function buildArchiveFiles(
  open: OpenReview,
  samples: Array<{
    osnId: string;
    evidenceId: string;
    artifactUrl: string | null;
    sudUrl: string | null;
    sudText: string | null;
  }>
): Promise<{ files: ArchiveFile[]; inventory: Array<{ path: string; sha256: string }> }> {
  const files: ArchiveFile[] = [];
  const inventory: Array<{ path: string; sha256: string }> = [];
  for (const row of open.requiredEvidence) {
    const sample = samples.find(
      (item) => item.osnId === row.osnId && item.evidenceId === row.evidenceId
    );
    if (!sample?.artifactUrl) {
      throw new Error("A required evidence file could not be fetched.");
    }
    const path = `tegria/realizations/${open.id}/evidences/${row.osnId}/${row.evidenceId || "evidence"}`;
    const archived = await fetchAsArchive(sample.artifactUrl, path);
    files.push(archived);
    inventory.push({ path, sha256: await sha256OfArchiveFile(archived) });
  }
  const sud = samples.find((s) => s.sudUrl || s.sudText);
  if (sud?.sudUrl) {
    const path = `tegria/realizations/${open.id}/artifact/index`;
    const archived = await fetchAsArchive(sud.sudUrl, path);
    files.push(archived);
    inventory.push({ path, sha256: await sha256OfArchiveFile(archived) });
  } else if (sud?.sudText) {
    const path = `tegria/realizations/${open.id}/artifact/outcome.txt`;
    const archived: ArchiveFile = {
      path,
      content: sud.sudText,
      encoding: "utf-8",
    };
    files.push(archived);
    inventory.push({ path, sha256: await sha256OfArchiveFile(archived) });
  } else {
    throw new Error("The realized artifact could not be fetched.");
  }
  files.push({
    path: `tegria/realizations/${open.id}/inventory.json`,
    content: `${JSON.stringify({ files: inventory }, null, 2)}\n`,
    encoding: "utf-8",
  });
  return { files, inventory };
}

function closeRecordContent(
  open: OpenReview,
  happy: boolean,
  inventory: Array<{ path: string; sha256: string }>
): string {
  return `${JSON.stringify(
    {
      id: open.id,
      volumeRoot: open.volumeRoot,
      realizedCommit: open.realizedCommit,
      runId: open.runId,
      tag: open.tag,
      result: happy ? "happy" : "half-happy",
      inventory,
    },
    null,
    2
  )}\n`;
}

async function writeCloseCommit(
  auth: RepoAuth,
  open: OpenReview,
  extraFiles: ArchiveFile[] = []
): Promise<void> {
  const recordPath = `tegria/realizations/${open.id}/record.json`;
  await commitReviewFiles(
    auth,
    `tegria: close realization ${open.id}`,
    async (current) => {
      if (!current.open || current.open.id !== open.id) return null;
      const attested = await attestedOwnerIds(auth, current.open);
      if (!current.open.requiredOwners.every((id) => attested.has(id))) {
        return null;
      }
      const happy = await happyFromLanded(auth, current.open);
      const inventory = await inventoryFromArchive(auth, current.open.id);
      const files = [...extraFiles];
      const existingRecord = await readReviewFile(auth, recordPath);
      if (!existingRecord) {
        files.push({
          path: recordPath,
          content: closeRecordContent(current.open, happy, inventory),
          encoding: "utf-8",
        });
      }
      return {
        files,
        coordination: { ...current, open: null },
      };
    },
    async () => {
      const snap = await readCoordination(auth);
      const record = await readReviewFile(auth, recordPath);
      return !snap.coordination.open && Boolean(record);
    }
  );
}

export async function publishAttestation(args: {
  gardenId: string;
  ownerGithubId: number;
  packRoot: string;
  packLoadedCommit: string;
  samples: Array<{
    osnId: string;
    evidenceId: string;
    artifactUrl: string | null;
    sudUrl: string | null;
    sudText: string | null;
  }>;
}): Promise<void> {
  const binding = getGardenBinding(args.gardenId);
  if (!binding) throw new Error("Garden is not connected.");
  const open = (await refreshGarden(args.gardenId)).coordination.open;
  if (!open || open.status !== "review") {
    throw new Error("The team review is not ready for attestation.");
  }
  if (
    !(await cockpitPackIsRealized({
      gardenId: args.gardenId,
      packRoot: args.packRoot,
      packLoadedCommit: args.packLoadedCommit,
    }))
  ) {
    throw new Error(CATCH_UP_SYNC_MESSAGE);
  }
  const verdicts = unpublishedVerdicts(args.gardenId);
  const owed = open.requiredEvidence.filter(
    (row) => row.ownerGithubId === args.ownerGithubId
  );
  for (const row of owed) {
    if (!verdictFor(verdicts, row)) {
      throw new Error("Every owed evidence needs a verdict before publishing.");
    }
  }
  const attestation = {
    owner_github_id: args.ownerGithubId,
    verdicts: owed.map((row) => ({
      osn_id: row.osnId,
      evidence_id: row.evidenceId,
      verdict: verdictFor(verdicts, row),
    })),
  };
  const attestPath = `tegria/realizations/${open.id}/attestations/${args.ownerGithubId}.json`;
  const auth = authFor(binding);
  const existing = await readReviewFile(auth, attestPath);
  if (existing) {
    await refreshAttestations(args.gardenId);
    const stillOpen = (await refreshGarden(args.gardenId)).coordination.open;
    if (stillOpen && stillOpen.id === open.id) {
      const attested = await attestedOwnerIds(auth, stillOpen);
      if (stillOpen.requiredOwners.every((id) => attested.has(id))) {
        await writeCloseCommit(auth, stillOpen);
      }
    }
    clearUnpublishedVerdicts(args.gardenId);
    await refreshAttestations(args.gardenId);
    await refreshGarden(args.gardenId);
    return;
  }

  await commitReviewFiles(
    auth,
    `tegria: attest realization ${open.id}`,
    async (current) => {
      const live = current.open;
      if (!live || live.id !== open.id || live.status !== "review") return null;
      const already = await readReviewFile(auth, attestPath);
      if (already) return null;
      const copied = await archiveAlreadyCopied(auth, live);
      const files: ArchiveFile[] = [
        {
          path: attestPath,
          content: `${JSON.stringify(attestation, null, 2)}\n`,
          encoding: "utf-8",
        },
      ];
      let inventory: Array<{ path: string; sha256: string }> = [];
      if (!copied) {
        const archive = await buildArchiveFiles(live, args.samples);
        files.push(...archive.files);
        inventory = archive.inventory;
      } else {
        inventory = await inventoryFromArchive(auth, live.id);
      }
      const attested = await attestedOwnerIds(auth, live);
      attested.add(args.ownerGithubId);
      const closing = live.requiredOwners.every((id) => attested.has(id));
      if (closing) {
        let happy = attestation.verdicts.every((row) => row.verdict === "approve");
        if (happy) {
          for (const ownerId of live.requiredOwners) {
            if (ownerId === args.ownerGithubId) continue;
            const text = await readReviewFile(
              auth,
              `tegria/realizations/${live.id}/attestations/${ownerId}.json`
            );
            if (!text) {
              happy = false;
              break;
            }
            const parsed = JSON.parse(text) as {
              verdicts?: Array<{ verdict?: string }>;
            };
            if ((parsed.verdicts || []).some((row) => row.verdict !== "approve")) {
              happy = false;
              break;
            }
          }
        }
        files.push({
          path: `tegria/realizations/${live.id}/record.json`,
          content: closeRecordContent(live, happy, inventory),
          encoding: "utf-8",
        });
        return { files, coordination: { ...current, open: null } };
      }
      if (!copied) {
        return {
          files,
          coordination: {
            ...current,
            open: { ...live, copyStatus: "copied" },
          },
        };
      }
      return { files };
    },
    async () => Boolean(await readReviewFile(auth, attestPath))
  );

  const landed = await readReviewFile(auth, attestPath);
  if (!landed) {
    throw new Error("The attestation commit did not land. Nothing was closed.");
  }

  const stillOpen = (await refreshGarden(args.gardenId)).coordination.open;
  if (stillOpen && stillOpen.id === open.id) {
    const attested = await attestedOwnerIds(auth, stillOpen);
    if (stillOpen.requiredOwners.every((id) => attested.has(id))) {
      await writeCloseCommit(auth, stillOpen);
    }
  }

  clearUnpublishedVerdicts(args.gardenId);
  await refreshAttestations(args.gardenId);
  await refreshGarden(args.gardenId);
}

export async function loadClosedHistory(
  gardenId: string
): Promise<
  Array<
    ClosedRealization & {
      artifactLinks: string[];
      evidenceLinks: string[];
    }
  >
> {
  const binding = getGardenBinding(gardenId);
  if (!binding) return [];
  const auth = authFor(binding);
  const closed = await listClosedRealizations(auth);
  const out = [];
  for (const record of closed) {
    const artifactDir = `tegria/realizations/${record.id}/artifact`;
    const evidenceDir = `tegria/realizations/${record.id}/evidences`;
    const artifactPaths = await listReviewFilesRecursive(auth, artifactDir);
    const evidencePaths = await listReviewFilesRecursive(auth, evidenceDir);
    const artifactLinks = (artifactPaths.length ? artifactPaths : [artifactDir]).map(
      (path) => reviewBlobUrl(auth, path)
    );
    const evidenceLinks = (evidencePaths.length ? evidencePaths : [evidenceDir]).map(
      (path) => reviewBlobUrl(auth, path)
    );
    out.push({ ...record, artifactLinks, evidenceLinks });
  }
  return out;
}

async function renewLeases(): Promise<void> {
  for (const binding of listGardenBindings()) {
    const rt = runtimeFor(binding.id);
    const ids = [rt.editSessionId, rt.syncSessionId].filter(Boolean) as string[];
    const holdId = rt.offerHoldSessionId;
    if (!ids.length && !holdId) continue;
    try {
      await updateCoordination(authFor(binding), (current, now) => {
        const pruned = pruneCoordination(current, now);
        const hold = liveOfferHold(pruned, now);
        return {
          ...pruned,
          offerHold:
            hold && holdId && hold.sessionId === holdId
              ? { ...hold, renewedAt: new Date(now).toISOString() }
              : pruned.offerHold,
          leases: pruned.leases.map((lease) =>
            ids.includes(lease.sessionId)
              ? { ...lease, renewedAt: new Date(now).toISOString() }
              : lease
          ),
        };
      });
      if (holdId) {
        await refreshGarden(binding.id);
      }
      if (rt.editSessionId) {
        const alive = await assertEditLeaseAlive(binding.id);
        if (!alive) {
          rt.expiredEditSessionId = rt.editSessionId;
          rt.editSessionId = null;
          notify();
          window.dispatchEvent(
            new CustomEvent("tegria-edit-lease-expired", {
              detail: { gardenId: binding.id, message: EDIT_EXPIRED_MESSAGE },
            })
          );
        }
      }
    } catch {
      /* next action fails closed */
    }
  }
}

function startRenewLoop(): void {
  if (renewTimer != null) return;
  renewTimer = window.setInterval(() => {
    void renewLeases();
  }, LEASE_RENEW_MS);
}

async function closeIfComplete(gardenId: string): Promise<void> {
  const binding = getGardenBinding(gardenId);
  const open = runtimeFor(gardenId).coordination.open;
  if (!binding || !open || open.status !== "review") return;
  const attested = attestedOwners(gardenId);
  if (!open.requiredOwners.every((id) => attested.has(id))) return;
  const auth = authFor(binding);
  await writeCloseCommit(auth, open);
  await refreshGarden(gardenId);
}

async function pollOnce(): Promise<void> {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") {
    return;
  }
  for (const binding of listGardenBindings()) {
    const rt = runtimeFor(binding.id);
    try {
      teamReviewMetrics.githubRequests += 1;
      const tip = await readReviewTipConditional(authFor(binding), rt.etag);
      if (tip.status === "unchanged") {
        teamReviewMetrics.notModified += 1;
        if (rt.offer) await refreshGarden(binding.id);
        continue;
      }
      if (tip.status === "missing") {
        rt.coordination = { open: null, offerHold: null, leases: [] };
        rt.etag = null;
        dropLocalOfferIfHoldLost(rt);
        notify();
        continue;
      }
      rt.etag = tip.etag;
      await refreshGarden(binding.id);
      await refreshAttestations(binding.id);
      await closeIfComplete(binding.id);
    } catch {
      /* display poll must not replace the OSNG */
    }
  }
}

export function startTeamReviewPolling(): void {
  if (pollTimer != null) return;
  pollTimer = window.setInterval(() => {
    void pollOnce();
  }, REVIEW_POLL_MS);
  if (!visibilityBound && typeof document !== "undefined") {
    visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void pollOnce();
    });
  }
  void pollOnce();
}

export async function refreshTeamReviewNow(gardenId?: string): Promise<void> {
  if (gardenId) {
    await refreshGarden(gardenId);
    await refreshAttestations(gardenId);
    return;
  }
  await pollOnce();
}

export function teamSamplesReady(gardenId: string): boolean {
  return runtimeFor(gardenId).teamSamplesReady;
}

export function markTeamSamplesReady(gardenId: string, ready: boolean): void {
  runtimeFor(gardenId).teamSamplesReady = ready;
}

export async function loadClosedBuildSamples(
  gardenId: string,
  reviewId: string
): Promise<
  Array<{
    osnId: string;
    evidenceId: string;
    artifactUrl: string | null;
    mediaType: string | null;
    notes: string | null;
    sudUrl: string | null;
    sudText: string | null;
    sudMediaKind: "software" | "document" | null;
  }>
> {
  const binding = getGardenBinding(gardenId);
  if (!binding) return [];
  const auth = authFor(binding);
  const evidencePaths = await listReviewFilesRecursive(
    auth,
    `tegria/realizations/${reviewId}/evidences`
  );
  const artifactPaths = await listReviewFilesRecursive(
    auth,
    `tegria/realizations/${reviewId}/artifact`
  );
  let sudUrl: string | null = null;
  let sudText: string | null = null;
  let sudMediaKind: "software" | "document" | null = null;
  for (const path of artifactPaths) {
    const blob = await readReviewBlob(auth, path);
    if (!blob) continue;
    if (/\.(html?)$/i.test(path) || path.endsWith("/index") || path.endsWith("/index.html")) {
      sudUrl = `data:text/html;base64,${blob.contentBase64}`;
      sudMediaKind = "software";
    } else {
      try {
        sudText = new TextDecoder().decode(
          Uint8Array.from(atob(blob.contentBase64), (c) => c.charCodeAt(0))
        );
        sudMediaKind = "document";
      } catch {
        sudUrl = `data:${blob.mediaType || "application/octet-stream"};base64,${blob.contentBase64}`;
      }
    }
  }
  const out = [];
  for (const path of evidencePaths) {
    const parts = path.split("/");
    const evidenceId = parts[parts.length - 1] || "";
    const osnId = parts[parts.length - 2] || "";
    const blob = await readReviewBlob(auth, path);
    if (!blob || !osnId) continue;
    const mediaType = blob.mediaType;
    const artifactUrl = `data:${mediaType || "application/octet-stream"};base64,${blob.contentBase64}`;
    out.push({
      osnId,
      evidenceId,
      artifactUrl,
      mediaType,
      notes: null,
      sudUrl,
      sudText,
      sudMediaKind,
    });
  }
  return out;
}

export async function loadRealizedVolumePack(
  gardenId: string,
  volumeRoot: string
): Promise<string | null> {
  const binding = getGardenBinding(gardenId);
  const open = runtimeFor(gardenId).coordination.open;
  if (!binding || !open?.realizedCommit) return null;
  const loaded = await loadPackageRepo(
    getStoredPat() || "",
    binding.owner,
    binding.repo,
    open.realizedCommit
  );
  const pack = packFromEnvelope(volumeFromLoaded(loaded, volumeRoot));
  return pack ? JSON.stringify(pack) : null;
}
