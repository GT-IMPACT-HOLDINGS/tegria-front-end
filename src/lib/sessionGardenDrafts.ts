/**
 * Browser-session OSNG drafts from Hanuman propose / cockpit packs.
 * Merged into the gallery garden for this SPA visit only — never written to
 * the OSNG store. Cleared on full page refresh.
 */

import type {
  StoreGardenNode,
  StorePackageManifest,
} from "./osngStoreClient";
import type { OsngNode, OsngPack } from "./packSession";

/** Synthetic package id for volumes that exist only in this browser session. */
export const SESSION_DRAFT_PACKAGE_ID = "session-draft";

export const SESSION_DRAFT_PACKAGE: StorePackageManifest = {
  id: SESSION_DRAFT_PACKAGE_ID,
  title: "Session drafts",
  description: "Proposed in this visit — lost on refresh; not on the GT3 store.",
  glyph: "◇",
  root_osn_id: "",
  target_tool_profile: null,
  medium: null,
};

type Listener = () => void;

const drafts = new Map<string, StoreGardenNode>();
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((fn) => fn());
}

export function subscribeSessionDrafts(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isSessionDraftPackageId(
  packageId: string | null | undefined
): boolean {
  return String(packageId || "") === SESSION_DRAFT_PACKAGE_ID;
}

function leanGraph(node: OsngNode | StoreGardenNode): StoreGardenNode["graph"] {
  const g = node.graph || {};
  return {
    parent_osn_ids: [...(g.parent_osn_ids || [])].map(String),
    child_osn_ids: [...(g.child_osn_ids || [])].map(String),
    standard_ancestor_osn_ids: [...(g.standard_ancestor_osn_ids || [])].map(
      String
    ),
  };
}

function leanFromPackNode(node: OsngNode): StoreGardenNode | null {
  const id = String(node.id || "").trim();
  if (!id) return null;
  const title =
    (typeof node.title === "string" && node.title.trim()) || id;
  const owner =
    typeof node.owner === "string" && node.owner.trim()
      ? node.owner.trim()
      : "";
  return {
    id,
    title,
    package_id: SESSION_DRAFT_PACKAGE_ID,
    owner,
    graph: leanGraph(node),
    output_spec: String(node.output_spec || ""),
    success_evidences: Array.isArray(node.success_evidences)
      ? node.success_evidences
      : [],
  };
}

/** Upsert cockpit / propose pack nodes into the session draft garden. */
export function registerSessionDraftPack(pack: OsngPack | null | undefined) {
  if (!pack || !Array.isArray(pack.nodes)) return;
  let changed = false;
  for (const raw of pack.nodes) {
    const lean = leanFromPackNode(raw);
    if (!lean) continue;
    const prev = drafts.get(lean.id);
    drafts.set(lean.id, lean);
    if (
      !prev ||
      prev.title !== lean.title ||
      prev.owner !== lean.owner ||
      prev.output_spec !== lean.output_spec ||
      JSON.stringify(prev.graph) !== JSON.stringify(lean.graph)
    ) {
      changed = true;
    }
  }
  if (changed) notify();
}

export function listSessionDraftNodes(): StoreGardenNode[] {
  return [...drafts.values()].map((n) => ({
    ...n,
    graph: {
      parent_osn_ids: [...n.graph.parent_osn_ids],
      child_osn_ids: [...n.graph.child_osn_ids],
      standard_ancestor_osn_ids: [...n.graph.standard_ancestor_osn_ids],
    },
  }));
}

/** Store nodes win on id; drafts fill gaps. */
export function unionGardenNodesWithDrafts(
  storeNodes: StoreGardenNode[]
): StoreGardenNode[] {
  const byId = new Map<string, StoreGardenNode>();
  for (const d of listSessionDraftNodes()) byId.set(d.id, d);
  for (const n of storeNodes) byId.set(n.id, n);
  return [...byId.values()];
}

export function hasSessionDraftsNotInStore(
  storeNodes: StoreGardenNode[]
): boolean {
  const storeIds = new Set(storeNodes.map((n) => n.id));
  for (const id of drafts.keys()) {
    if (!storeIds.has(id)) return true;
  }
  return false;
}
