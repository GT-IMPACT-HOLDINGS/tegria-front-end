/**
 * Cited-spec cone walks (mirrors GTIH lib/osngCones.js) for garden UI.
 * Pure — no I/O.
 */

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
  results: ConeGraphNode[]
): void {
  if (!rootId || seen.has(rootId)) return;
  const osn = byId.get(rootId);
  if (!osn) return;
  seen.add(rootId);
  results.push(osn);
  const childIds = Array.isArray(osn.graph?.child_osn_ids)
    ? osn.graph!.child_osn_ids!
    : [];
  for (const childId of childIds) {
    collectDescendants(String(childId), byId, seen, results);
  }
}

export function collectNativeAncestors(
  osn: ConeGraphNode,
  byId: Map<string, ConeGraphNode>,
  seen: Set<string>,
  results: ConeGraphNode[]
): void {
  const parentIds = Array.isArray(osn.graph?.parent_osn_ids)
    ? osn.graph!.parent_osn_ids!
    : [];
  for (const parentId of parentIds) {
    const parent = byId.get(String(parentId));
    if (!parent || seen.has(parent.id)) continue;
    seen.add(parent.id);
    results.push(parent);
    collectNativeAncestors(parent, byId, seen, results);
  }
}

export function standardAncestorIds(osn: ConeGraphNode | null | undefined): string[] {
  return Array.isArray(osn?.graph?.standard_ancestor_osn_ids)
    ? osn!.graph!.standard_ancestor_osn_ids!.map(String)
    : [];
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
  expandedCones: Set<string>
): void {
  if (!cited || expandedCones.has(cited.id)) return;
  expandedCones.add(cited.id);
  collectDescendants(cited.id, byId, seen, results);
  collectNativeAncestors(cited, byId, seen, results);
  for (const stdId of standardAncestorIds(cited)) {
    includeCitedSpecCone(byId.get(stdId), byId, seen, results, expandedCones);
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
  includeCitedSpecCone(byId.get(seedId), byId, seen, results, expandedCones);
  return results;
}
