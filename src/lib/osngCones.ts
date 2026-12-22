/**
 * Cited-spec cone walks (mirrors GTIH lib/osngCones.js) for garden UI.
 * Pure — no I/O. Native descendants use derived children (osn/0.4).
 */

import { buildChildrenIndex, childrenOf, parentsOf, standardsOf } from "./osngGraph";

export type ConeGraphNode = {
  id: string;
  graph?: {
    parent_osn_ids?: string[];
    child_osn_ids?: string[];
    standard_ancestor_osn_ids?: string[];
  } | null;
};

export function collectDescendants(
  rootId: string,
  byId: Map<string, ConeGraphNode>,
  seen: Set<string>,
  results: ConeGraphNode[],
  childrenIndex?: Map<string, string[]>
): void {
  if (!rootId || seen.has(rootId)) return;
  const osn = byId.get(rootId);
  if (!osn) return;
  seen.add(rootId);
  results.push(osn);
  const index = childrenIndex || buildChildrenIndex(byId.values());
  for (const childId of childrenOf(rootId, index)) {
    collectDescendants(String(childId), byId, seen, results, index);
  }
}

export function collectNativeAncestors(
  osn: ConeGraphNode,
  byId: Map<string, ConeGraphNode>,
  seen: Set<string>,
  results: ConeGraphNode[]
): void {
  for (const parentId of parentsOf(osn)) {
    const parent = byId.get(String(parentId));
    if (!parent || seen.has(parent.id)) continue;
    seen.add(parent.id);
    results.push(parent);
    collectNativeAncestors(parent, byId, seen, results);
  }
}

export function standardAncestorIds(osn: ConeGraphNode | null | undefined): string[] {
  return standardsOf(osn);
}

/**
 * Cited spec cone: node + native descendants + native ancestors,
 * then the full cone of each standard ancestor it cites, recursively.
 */
export function includeCitedSpecCone(
  cited: ConeGraphNode | undefined,
  byId: Map<string, ConeGraphNode>,
  seen: Set<string>,
  results: ConeGraphNode[],
  expandedCones: Set<string>,
  childrenIndex?: Map<string, string[]>
): void {
  if (!cited || expandedCones.has(cited.id)) return;
  expandedCones.add(cited.id);
  const index = childrenIndex || buildChildrenIndex(byId.values());
  collectDescendants(cited.id, byId, seen, results, index);
  collectNativeAncestors(cited, byId, seen, results);
  for (const stdId of standardAncestorIds(cited)) {
    includeCitedSpecCone(
      byId.get(stdId),
      byId,
      seen,
      results,
      expandedCones,
      index
    );
  }
}

/** Full cited-spec cone of a single seed OSN (e.g. a volume root). */
export function resolveConeOfOsn(
  seedId: string,
  byId: Map<string, ConeGraphNode>
): ConeGraphNode[] {
  const results: ConeGraphNode[] = [];
  const seen = new Set<string>();
  const expandedCones = new Set<string>();
  const childrenIndex = buildChildrenIndex(byId.values());
  includeCitedSpecCone(
    byId.get(seedId),
    byId,
    seen,
    results,
    expandedCones,
    childrenIndex
  );
  return results;
}
