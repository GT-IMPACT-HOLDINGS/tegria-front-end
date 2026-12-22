/**
 * Uni-sided native graph helpers (osn/0.4).
 * Stored edges: descendant → ancestor via parent_osn_ids only.
 * child_osn_ids in YAML is non-authoritative; runtimes derive children.
 */

export const OSN_SCHEMA_VERSION_CURRENT = "osn/0.4";

export type GraphLike = {
  parent_osn_ids?: unknown;
  child_osn_ids?: unknown;
  standard_ancestor_osn_ids?: unknown;
};

export type NodeWithGraph = {
  id?: unknown;
  graph?: GraphLike | null;
};

export function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export function parentsOf(node: NodeWithGraph | null | undefined): string[] {
  return stringIds(node?.graph?.parent_osn_ids);
}

export function standardsOf(node: NodeWithGraph | null | undefined): string[] {
  return stringIds(node?.graph?.standard_ancestor_osn_ids);
}

/** Strip authored parent→child lists (legacy 0.3 dual-write is ignored). */
export function normalizeGraphForRead(graph: GraphLike | null | undefined): {
  parent_osn_ids: string[];
  child_osn_ids: string[];
  standard_ancestor_osn_ids: string[];
} {
  return {
    parent_osn_ids: stringIds(graph?.parent_osn_ids),
    child_osn_ids: [],
    standard_ancestor_osn_ids: stringIds(graph?.standard_ancestor_osn_ids),
  };
}

/** Graph shape written by Tegria for osn/0.4 (child_osn_ids always empty). */
export function graphForWrite0_4(graph: GraphLike | null | undefined): {
  parent_osn_ids: string[];
  child_osn_ids: string[];
  standard_ancestor_osn_ids: string[];
} {
  return {
    parent_osn_ids: stringIds(graph?.parent_osn_ids),
    child_osn_ids: [],
    standard_ancestor_osn_ids: stringIds(graph?.standard_ancestor_osn_ids),
  };
}

/**
 * Reverse-index: parentId → child ids that list that parent.
 * Sibling order = stable string sort of child ids (0.4 has no authored order).
 */
export function buildChildrenIndex(
  nodes: Iterable<NodeWithGraph>
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const node of nodes) {
    const childId = String(node?.id || "").trim();
    if (!childId) continue;
    for (const parentId of parentsOf(node)) {
      const p = String(parentId || "").trim();
      if (!p) continue;
      const list = index.get(p);
      if (list) list.push(childId);
      else index.set(p, [childId]);
    }
  }
  for (const [pid, kids] of index) {
    kids.sort((a, b) => a.localeCompare(b));
    index.set(pid, kids);
  }
  return index;
}

export function childrenOf(
  parentId: string,
  childrenIndex: Map<string, string[]>
): string[] {
  return childrenIndex.get(String(parentId || "").trim()) || [];
}

/** Normalize a parsed OSN in place for read (strip authored children). */
export function normalizeOsnForRead<T extends NodeWithGraph>(osn: T): T {
  const g = normalizeGraphForRead(osn.graph || undefined);
  osn.graph = g;
  return osn;
}
