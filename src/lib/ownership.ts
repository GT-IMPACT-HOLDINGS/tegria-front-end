/**
 * OSN ownership by GitHub identity (Tegria v0.1, Git gardens only).
 *
 * An OSN is owned only when it carries a numeric `owner_github_id`.
 * `owner` holds the GitHub login for display. Legacy `owner` strings
 * (e.g. "Ram", "Thor") without `owner_github_id` stay unowned.
 */

import { finiteGithubId } from "./git/osngPackageCodec";
import type { GitHubIdentity } from "./git/githubPatAuth";
import type { OsngNode, OsngPack } from "./packSession";

export type OwnerLike = {
  owner?: unknown;
  owner_github_id?: unknown;
} | null | undefined;

export function ownerGithubIdOf(node: OwnerLike): number | null {
  return finiteGithubId(node?.owner_github_id);
}

export function isOwned(node: OwnerLike): boolean {
  return ownerGithubIdOf(node) != null;
}

/** Login to display beside an OSN name; "" when the OSN is unowned. */
export function ownerLoginOf(node: OwnerLike): string {
  if (!isOwned(node)) return "";
  return typeof node?.owner === "string" ? node.owner.trim() : "";
}

export function isOwnedBy(node: OwnerLike, me: GitHubIdentity | null): boolean {
  const id = ownerGithubIdOf(node);
  return id != null && !!me && me.id === id;
}

/**
 * May the current user change this OSN?
 * - Not Git-bound (Samples, unbound drafts): always.
 * - Unowned: always.
 * - Owned by me: yes.
 * - Owned by someone else, or owned while I have no identity: no.
 */
export function canMutateOsn(
  node: OwnerLike,
  me: GitHubIdentity | null,
  gitBound: boolean
): boolean {
  if (!gitBound) return true;
  const id = ownerGithubIdOf(node);
  if (id == null) return true;
  return !!me && me.id === id;
}

function withOwner(node: OsngNode, me: GitHubIdentity): OsngNode {
  if (node.owner === me.login && node.owner_github_id === me.id) return node;
  return { ...node, owner: me.login, owner_github_id: me.id };
}

/**
 * Stamp `me` as owner on every node, or only on `ids` when given.
 * Returns the same pack object when nothing changed.
 */
export function stampOwner(
  pack: OsngPack,
  me: GitHubIdentity,
  ids?: Iterable<string>
): OsngPack {
  const only = ids ? new Set([...ids].map((id) => String(id || "").trim())) : null;
  let changed = false;
  const nodes = pack.nodes.map((node) => {
    const id = String(node.id || "").trim();
    if (only && !only.has(id)) return node;
    const next = withOwner(node, me);
    if (next !== node) changed = true;
    return next;
  });
  return changed ? { ...pack, nodes } : pack;
}

export type ReconcileResult = {
  pack: OsngPack;
  /** Existing OSNs owned by others whose returned changes were discarded. */
  blockedIds: string[];
};

function withoutOwnerFields(node: OsngNode): Record<string, unknown> {
  const { owner: _owner, owner_github_id: _gid, ...rest } = node;
  void _owner;
  void _gid;
  return rest;
}

function nodeChanged(prior: OsngNode, next: OsngNode): boolean {
  return JSON.stringify(prior) !== JSON.stringify(next);
}

/**
 * Repair an `edit_osng` result for a Git-bound pack.
 * Hanuman's allowlist drops `owner_github_id` and may rewrite `owner`
 * (empty becomes "Ram"), so Tegria restores ownership from the prior pack.
 * - New ids: owned by `me` (when known).
 * - Existing ids: keep the prior owner fields.
 * - Existing ids owned by someone else: keep the prior node unchanged.
 * - Ids owned by someone else that the turn dropped: re-inserted unchanged.
 */
export function reconcileEditTurn(
  prior: OsngPack,
  revised: OsngPack,
  me: GitHubIdentity | null
): ReconcileResult {
  const priorById = new Map<string, OsngNode>();
  for (const n of prior.nodes) {
    const id = String(n.id || "").trim();
    if (id) priorById.set(id, n);
  }
  const blockedIds: string[] = [];
  const seen = new Set<string>();
  const nodes: OsngNode[] = [];

  for (const node of revised.nodes) {
    const id = String(node.id || "").trim();
    if (id) seen.add(id);
    const before = id ? priorById.get(id) : undefined;
    if (!before) {
      nodes.push(me ? withOwner(node, me) : node);
      continue;
    }
    if (isOwned(before) && !isOwnedBy(before, me)) {
      nodes.push(before);
      if (nodeChanged(withoutOwnerFields(before) as OsngNode, withoutOwnerFields(node) as OsngNode)) {
        blockedIds.push(id);
      }
      continue;
    }
    const restored: OsngNode = { ...node };
    if (typeof before.owner === "string") restored.owner = before.owner;
    else delete restored.owner;
    const gid = ownerGithubIdOf(before);
    if (gid != null) restored.owner_github_id = gid;
    else delete restored.owner_github_id;
    nodes.push(restored);
  }

  for (const n of prior.nodes) {
    const id = String(n.id || "").trim();
    if (!id || seen.has(id)) continue;
    if (isOwned(n) && !isOwnedBy(n, me)) {
      nodes.push(n);
      blockedIds.push(id);
    }
  }

  return { pack: { ...revised, nodes }, blockedIds };
}

/** Status-line note for edit-turn changes that were blocked by ownership. */
export function blockedEditNote(blockedIds: string[]): string {
  const n = blockedIds.length;
  if (!n) return "";
  return `Kept ${n} OSN${n === 1 ? "" : "s"} owned by others unchanged.`;
}
