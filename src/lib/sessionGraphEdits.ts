/**
 * Browser-session OSNG graph edits from the gallery (native / standard links).
 * Lost on full page refresh. Merged into garden view and opened volume envelopes.
 */

import type {
  StoreGarden,
  StoreGardenEdge,
  StoreGardenNode,
  StoreGardenVolume,
  StoreVolumeEnvelope,
} from "./osngStoreClient";
import { buildChildrenIndex, childrenOf, graphForWrite0_4 } from "./osngGraph";
import {
  SESSION_DRAFT_PACKAGE,
  SESSION_DRAFT_PACKAGE_ID,
  unionGardenNodesWithDrafts,
} from "./sessionGardenDrafts";

export type NodeGraph = {
  parent_osn_ids: string[];
  child_osn_ids: string[];
  standard_ancestor_osn_ids: string[];
};

type Listener = () => void;

const overrides = new Map<string, NodeGraph>();
const listeners = new Set<Listener>();

/** True while gallery rubber-band pick mode is active (blocks modal Esc close). */
let gardenLinkPickActive = false;

export function setGardenLinkPickActive(active: boolean) {
  gardenLinkPickActive = Boolean(active);
}

export function isGardenLinkPickActive(): boolean {
  return gardenLinkPickActive;
}

function notify() {
  listeners.forEach((fn) => fn());
}

export function subscribeSessionGraph(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function cloneGraph(g: NodeGraph | undefined | null): NodeGraph {
  // Authored child lists are never stored in session overrides (osn/0.4).
  return {
    ...graphForWrite0_4(g || undefined),
  };
}

function baselineFromNode(node: {
  id?: string;
  graph?: Partial<NodeGraph> | null;
}): NodeGraph {
  return cloneGraph(node.graph || null);
}

/**
 * Drop session overrides for these OSNs. Git gardens call this after loading
 * the working branch: committed links live in YAML, and a stale override would
 * mask graph changes pulled from teammates.
 */
export function clearSessionGraphOverrides(ids: Iterable<string>): void {
  let changed = false;
  for (const id of ids) {
    if (overrides.delete(String(id))) changed = true;
  }
  if (changed) notify();
}

/** Fill runtime-derived child_osn_ids on a node list for UI walks. */
function withDerivedChildren(nodes: StoreGardenNode[]): StoreGardenNode[] {
  const index = buildChildrenIndex(
    nodes.map((n) => ({ id: n.id, graph: effectiveGraph(n) }))
  );
  return nodes.map((n) => {
    const g = effectiveGraph(n);
    return {
      ...n,
      graph: {
        ...g,
        child_osn_ids: childrenOf(n.id, index),
      },
    };
  });
}

/** Effective graph for a node (session override or store baseline). */
export function effectiveGraph(node: {
  id?: string;
  graph?: Partial<NodeGraph> | null;
}): NodeGraph {
  const id = String(node.id || "");
  if (id && overrides.has(id)) return cloneGraph(overrides.get(id)!);
  return baselineFromNode(node);
}

function setOverride(id: string, graph: NodeGraph) {
  overrides.set(String(id), cloneGraph(graph));
}

function nodeMap(garden: StoreGarden): Map<string, StoreGardenNode> {
  const m = new Map<string, StoreGardenNode>();
  for (const n of garden.nodes) m.set(n.id, n);
  return m;
}

function effectiveOf(
  id: string,
  byId: Map<string, StoreGardenNode>
): NodeGraph | null {
  const n = byId.get(id);
  if (!n) {
    if (overrides.has(id)) return cloneGraph(overrides.get(id)!);
    return null;
  }
  return effectiveGraph(n);
}

/** Walk native parents; true if `target` is reachable. */
function reachesViaParents(
  startId: string,
  targetId: string,
  byId: Map<string, StoreGardenNode>
): boolean {
  const seen = new Set<string>();
  const stack = [startId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === targetId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const g = effectiveOf(id, byId);
    if (!g) continue;
    for (const p of g.parent_osn_ids) stack.push(p);
  }
  return false;
}

export function nativeParentOf(
  osnId: string,
  garden: StoreGarden
): string | null {
  const n = nodeMap(garden).get(osnId);
  if (!n) return null;
  const parents = effectiveGraph(n).parent_osn_ids;
  return parents[0] || null;
}

export function standardAncestorsOf(
  osnId: string,
  garden: StoreGarden
): string[] {
  const n = nodeMap(garden).get(osnId);
  if (!n) return [];
  return effectiveGraph(n).standard_ancestor_osn_ids;
}

export type GraphEditResult = { ok: true } | { ok: false; error: string };

/** Link descendant → native parent (one parent max). */
export function attachNativeParent(
  descendantId: string,
  parentId: string,
  garden: StoreGarden
): GraphEditResult {
  const child = String(descendantId || "").trim();
  const parent = String(parentId || "").trim();
  if (!child || !parent) return { ok: false, error: "Missing OSN." };
  if (child === parent) return { ok: false, error: "Cannot link an OSN to itself." };

  const byId = nodeMap(garden);
  if (!byId.has(child) || !byId.has(parent)) {
    return { ok: false, error: "OSN not found in garden." };
  }

  const childG = effectiveOf(child, byId)!;
  if (childG.parent_osn_ids.length > 0) {
    return { ok: false, error: "OSN already has a native parent." };
  }

  // Cycle: parent must not already be under child (child is ancestor of parent).
  if (reachesViaParents(parent, child, byId)) {
    return { ok: false, error: "That link would create a native cycle." };
  }

  childG.parent_osn_ids = [parent];
  childG.child_osn_ids = [];
  setOverride(child, childG);
  notify();
  return { ok: true };
}

export function detachNativeParent(
  descendantId: string,
  garden: StoreGarden
): GraphEditResult {
  const child = String(descendantId || "").trim();
  const byId = nodeMap(garden);
  if (!byId.has(child)) return { ok: false, error: "OSN not found in garden." };

  const childG = effectiveOf(child, byId)!;
  if (!childG.parent_osn_ids.length) {
    return { ok: false, error: "OSN has no native parent." };
  }
  childG.parent_osn_ids = [];
  childG.child_osn_ids = [];
  setOverride(child, childG);
  notify();
  return { ok: true };
}

export function attachStandardAncestor(
  descendantId: string,
  standardId: string,
  garden: StoreGarden
): GraphEditResult {
  const child = String(descendantId || "").trim();
  const std = String(standardId || "").trim();
  if (!child || !std) return { ok: false, error: "Missing OSN." };
  if (child === std) return { ok: false, error: "Cannot cite an OSN as its own standard." };

  const byId = nodeMap(garden);
  if (!byId.has(child) || !byId.has(std)) {
    return { ok: false, error: "OSN not found in garden." };
  }

  const childG = effectiveOf(child, byId)!;
  if (childG.standard_ancestor_osn_ids.includes(std)) {
    return { ok: false, error: "That standard is already cited." };
  }
  childG.standard_ancestor_osn_ids = [
    ...childG.standard_ancestor_osn_ids,
    std,
  ];
  setOverride(child, childG);
  notify();
  return { ok: true };
}

export function detachStandardAncestor(
  descendantId: string,
  standardId: string,
  garden: StoreGarden
): GraphEditResult {
  const child = String(descendantId || "").trim();
  const std = String(standardId || "").trim();
  const byId = nodeMap(garden);
  if (!byId.has(child)) return { ok: false, error: "OSN not found in garden." };

  const childG = effectiveOf(child, byId)!;
  if (!childG.standard_ancestor_osn_ids.includes(std)) {
    return { ok: false, error: "That standard is not cited." };
  }
  childG.standard_ancestor_osn_ids = childG.standard_ancestor_osn_ids.filter(
    (id) => id !== std
  );
  setOverride(child, childG);
  notify();
  return { ok: true };
}

function rebuildEdges(nodes: StoreGardenNode[]): StoreGardenEdge[] {
  const edges: StoreGardenEdge[] = [];
  const seen = new Set<string>();
  const push = (kind: "native" | "standard", from: string, to: string) => {
    const key = `${kind}|${from}|${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ kind, from, to });
  };
  // Native edges: child → parent stored; board edge is parent → child.
  for (const n of nodes) {
    const g = effectiveGraph(n);
    for (const parent of g.parent_osn_ids) {
      push("native", parent, n.id);
    }
    for (const std of g.standard_ancestor_osn_ids) {
      push("standard", n.id, std);
    }
  }
  return edges;
}

/**
 * Native volume membership (root + descendants), BFS on derived children.
 * Mirrors GTIH `collectVolumeMemberIds`.
 */
export function collectSessionVolumeMemberIds<
  T extends { id?: string; graph?: Partial<NodeGraph> | null }
>(rootId: string, nodes: T[]): string[] {
  const root = String(rootId || "").trim();
  if (!root) return [];
  const byId = new Map<string, T>();
  for (const n of nodes) {
    const id = String(n.id || "");
    if (id) byId.set(id, n);
  }
  if (!byId.has(root)) return [];
  const index = buildChildrenIndex(
    [...byId.values()].map((n) => ({
      id: String(n.id || ""),
      graph: effectiveGraph(n),
    }))
  );
  const out: string[] = [];
  const seen = new Set<string>();
  const queue = [root];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node) continue;
    out.push(id);
    for (const child of childrenOf(id, index)) {
      if (byId.has(child) && !seen.has(child)) queue.push(child);
    }
  }
  return out;
}

/** Rebuild volume list from effective native parents (store isVolumeRoot rule). */
function rebuildVolumes(nodes: StoreGardenNode[]): StoreGardenVolume[] {
  const volumes: StoreGardenVolume[] = [];
  for (const n of nodes) {
    const g = effectiveGraph(n);
    if (g.parent_osn_ids.length > 0) continue;
    volumes.push({
      volume_root_id: n.id,
      package_id: n.package_id,
      label: n.title || n.id,
      osn_ids: collectSessionVolumeMemberIds(n.id, nodes),
    });
  }
  volumes.sort((a, b) => {
    const pc = a.package_id.localeCompare(b.package_id);
    if (pc !== 0) return pc;
    return a.label.localeCompare(b.label);
  });
  return volumes;
}

/** Git garden with session graph edits applied (no Samples drafts). */
export function applySessionGraphToGarden(garden: StoreGarden): StoreGarden {
  const nodes = withDerivedChildren(garden.nodes);
  return {
    ...garden,
    nodes,
    edges: rebuildEdges(nodes),
    volumes: rebuildVolumes(nodes),
  };
}

/** Garden with session drafts + graph edits applied (nodes + edges + volumes). */
export function mergeSessionIntoGarden(garden: StoreGarden): StoreGarden {
  const pooled = unionGardenNodesWithDrafts(garden.nodes);
  const nodes = withDerivedChildren(pooled);
  const hasDraftVolume = nodes.some(
    (n) =>
      effectiveGraph(n).parent_osn_ids.length === 0 &&
      n.package_id === SESSION_DRAFT_PACKAGE_ID
  );
  const packages = hasDraftVolume
    ? garden.packages.some((p) => p.id === SESSION_DRAFT_PACKAGE_ID)
      ? garden.packages
      : [...garden.packages, SESSION_DRAFT_PACKAGE]
    : garden.packages;
  return {
    ...garden,
    packages,
    nodes,
    edges: rebuildEdges(nodes),
    volumes: rebuildVolumes(nodes),
  };
}

/** Volume envelope from the session-merged node pool (store + drafts). */
export function envelopeFromSessionPool(
  rootId: string,
  poolNodes: StoreGardenNode[]
): StoreVolumeEnvelope | null {
  const root = String(rootId || "").trim();
  if (!root) return null;
  const patched = applySessionGraphToNodes(poolNodes);
  const memberIds = collectSessionVolumeMemberIds(root, patched);
  if (!memberIds.includes(root)) return null;
  const byId = new Map(patched.map((n) => [String(n.id || ""), n]));
  const nodes = memberIds
    .map((id) => byId.get(id))
    .filter((n): n is StoreGardenNode => Boolean(n));
  if (!nodes.length) return null;
  const rootNode = byId.get(root);
  return {
    status: "ok",
    package_id: rootNode?.package_id || SESSION_DRAFT_PACKAGE_ID,
    root_osn_id: root,
    nodes,
  };
}

/** Apply session graph overrides onto any node list (e.g. opened volume). */
export function applySessionGraphToNodes<
  T extends { id?: string; graph?: Partial<NodeGraph> | null }
>(nodes: T[]): T[] {
  const patched = nodes.map((n) => {
    const id = String(n.id || "");
    if (!id) return n;
    return {
      ...n,
      graph: effectiveGraph(n),
    };
  });
  const index = buildChildrenIndex(
    patched.map((n) => ({
      id: String(n.id || ""),
      graph: n.graph || undefined,
    }))
  );
  return patched.map((n) => {
    const id = String(n.id || "");
    if (!id || !n.graph) return n;
    return {
      ...n,
      graph: {
        ...n.graph,
        child_osn_ids: childrenOf(id, index),
      },
    };
  });
}

/**
 * Apply session graph edits and keep only native members of the volume root
 * under the session graph.
 *
 * `gardenNodes` (full garden) is required so session-attached descendants that
 * are not on the store volume yet can still be pulled into the cockpit pack.
 * Store envelope nodes win on id collision (same lean shape either way).
 */
export function applySessionToVolumeEnvelope<
  T extends { id?: string; graph?: Partial<NodeGraph> | null }
>(
  envelope: {
    root_osn_id?: string;
    nodes?: T[];
  },
  gardenNodes?: T[] | null
): { root_osn_id?: string; nodes: T[] } {
  const root = String(envelope.root_osn_id || "").trim();
  const byId = new Map<string, T>();
  for (const n of gardenNodes || []) {
    const id = String(n.id || "");
    if (id) byId.set(id, n);
  }
  for (const n of envelope.nodes || []) {
    const id = String(n.id || "");
    if (id) byId.set(id, n);
  }
  const patched = applySessionGraphToNodes([...byId.values()]);
  if (!root) return { ...envelope, nodes: patched };
  const memberIds = collectSessionVolumeMemberIds(root, patched);
  const patchedById = new Map(
    patched.map((n) => [String(n.id || ""), n] as const)
  );
  const nodes = memberIds
    .map((id) => patchedById.get(id))
    .filter((n): n is T => Boolean(n));
  return {
    ...envelope,
    root_osn_id: root,
    nodes,
  };
}
