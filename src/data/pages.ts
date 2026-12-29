import { buildChildrenIndex, childrenOf } from "../lib/osngGraph";
import { ownerLoginOf } from "../lib/ownership";

export interface PageSection {
  anchorId?: string;
  heading: string;
  blocks: PageBlock[];
}

export interface PageBlock {
  type: "paragraph" | "labeled" | "list" | "quote";
  label?: string;
  text: string;
}

export interface PageData {
  id: string;
  title: string;
  emoji: string;
  subtitle: string;
  breadcrumb: string[];
  owner?: string;
  /** GitHub login of the owner; set only when the OSN is owned (Git gardens). */
  ownerLogin?: string;
  sections: PageSection[];
}

export interface TreeItem {
  id: string;
  label: string;
  type: "folder" | "file" | "task";
  status?: "draft" | "ready" | "approved";
  depth: number;
  parentId?: string;
  /** GitHub login of the owner; set only when the OSN is owned (Git gardens). */
  ownerLogin?: string;
}

const OSN_ID_LIKE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.osn$/i;

function looksLikeOsnId(value: string): boolean {
  return OSN_ID_LIKE.test(String(value || "").trim());
}

/** Cockpit/garden display label. Prefers OSN `title` (source of truth). */
export function labelFromRaw(
  raw: Record<string, unknown>,
  fallbackId: string,
  priorTitle?: string
): string {
  if (typeof raw.title === "string" && raw.title.trim()) return raw.title.trim();
  const spec = String(raw.output_spec || "");
  const lines = spec
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (/^Deliver a System Under Development/i.test(line)) continue;
    if (
      line.length <= 60 &&
      !line.endsWith(":") &&
      !line.startsWith("-") &&
      !line.startsWith("•")
    ) {
      return line;
    }
  }
  const prior = typeof priorTitle === "string" ? priorTitle.trim() : "";
  if (prior && !looksLikeOsnId(prior)) return prior;
  const pkg =
    typeof raw.package_id === "string" && raw.package_id.trim()
      ? raw.package_id.trim().replace(/[-_]+/g, " ")
      : "";
  if (pkg) return pkg;
  if (fallbackId && !looksLikeOsnId(fallbackId)) return fallbackId;
  return "Untitled OSN";
}

function graphOf(raw: Record<string, unknown>) {
  const g = raw.graph;
  if (!g || typeof g !== "object") {
    return {
      parent_osn_ids: [] as string[],
      child_osn_ids: [] as string[],
    };
  }
  const o = g as Record<string, unknown>;
  return {
    parent_osn_ids: Array.isArray(o.parent_osn_ids)
      ? o.parent_osn_ids.map(String)
      : [],
    child_osn_ids: Array.isArray(o.child_osn_ids)
      ? o.child_osn_ids.map(String)
      : [],
  };
}

/** Map a GTIH propose / store volume envelope into Tegria pages + tree.
 * Day-zero cockpit shows only output_spec + success_evidences (lower cognitive load).
 * seed / thematic_lenses remain on the OSN for Hanuman labor; they are not rendered here.
 */
export function mapOsngEnvelopeToTegria(
  envelope: {
    root_osn_id?: string;
    nodes?: Array<Record<string, unknown>>;
  },
  opts?: {
    status?: "draft" | "ready" | "approved";
    /** Prior cockpit titles by OSN id — used when a remapped node lacks `title`. */
    priorTitles?: Record<string, string>;
  }
): { pages: Record<string, PageData>; tree: TreeItem[]; rootId: string | null } {
  const nodes = Array.isArray(envelope?.nodes) ? envelope.nodes : [];
  const pages: Record<string, PageData> = {};
  const byId = new Map<string, Record<string, unknown>>();
  const treeStatus = opts?.status ?? "draft";
  const isReady = treeStatus === "ready";
  const priorTitles = opts?.priorTitles || {};

  nodes.forEach((raw, index) => {
    const id = String(raw.id || envelope.root_osn_id || `node-${index}`);
    byId.set(id, raw);
    const title = labelFromRaw(raw, id, priorTitles[id]);
    const outputSpec = String(raw.output_spec || "");
    const evidences = Array.isArray(raw.success_evidences)
      ? raw.success_evidences
      : [];

    const evidenceLines = evidences
      .map((e) => {
        const o = e as {
          evidence_id?: string;
          kind?: string;
          inspection_prompt?: string;
        };
        return String(o.inspection_prompt || "").trim();
      })
      .filter(Boolean);

    const owner =
      typeof raw.owner === "string" && raw.owner.trim()
        ? raw.owner.trim()
        : undefined;

    const ownerLogin = ownerLoginOf(raw) || undefined;

    pages[id] = {
      id,
      title,
      emoji: isReady ? "📘" : "🌱",
      subtitle: "",
      breadcrumb: [title, title],
      owner,
      ownerLogin,
      sections: [
        {
          heading: "Desired outcome",
          blocks: [{ type: "paragraph", text: outputSpec || "(empty)" }],
        },
        {
          heading: "Required evidences",
          anchorId: "doe",
          blocks: evidenceLines.length
            ? evidenceLines.map((text) => ({ type: "list" as const, text }))
            : [{ type: "paragraph", text: "(none)" }],
        },
      ],
    };
  });

  const rootId =
    (envelope.root_osn_id && pages[envelope.root_osn_id]
      ? envelope.root_osn_id
      : [...byId.keys()][0]) || null;

  const volumeTitle = rootId && pages[rootId] ? pages[rootId].title : "";
  for (const id of Object.keys(pages)) {
    pages[id].breadcrumb = [volumeTitle || pages[id].title, pages[id].title];
  }

  const tree: TreeItem[] = [];
  if (rootId) {
    const childIndex = buildChildrenIndex(
      [...byId.entries()].map(([id, raw]) => ({
        id,
        graph: graphOf(raw),
      }))
    );
    const visit = (id: string, depth: number, parentId?: string) => {
      if (!pages[id]) return;
      tree.push({
        id,
        label: pages[id].title,
        type: "folder",
        status: treeStatus,
        depth,
        parentId,
        ownerLogin: pages[id].ownerLogin,
      });
      const kids = childrenOf(id, childIndex).filter((c) => pages[c]);
      kids.forEach((childId) => visit(childId, depth + 1, id));
    };
    visit(rootId, 0);
    // Orphans (not under root walk) — append flat so nothing is lost
    for (const id of Object.keys(pages)) {
      if (!tree.some((t) => t.id === id)) {
        tree.push({
          id,
          label: pages[id].title,
          type: "folder",
          status: treeStatus,
          depth: 0,
          ownerLogin: pages[id].ownerLogin,
        });
      }
    }
  }

  return { pages, tree, rootId };
}

/** Day-zero starts empty (no Checkout mock). */
export const pages: Record<string, PageData> = {};
