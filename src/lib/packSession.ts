/**
 * In-memory system pack and browser-session evidence.
 * Realization sends this pack to Hanuman. Sample YAML on the server is not written.
 */

import { resolveGtihAbsoluteUrl } from "../deployTarget";
import { buildChildrenIndex, childrenOf } from "./osngGraph";

export type OsngNode = Record<string, unknown> & {
  id?: string;
  title?: string;
  owner?: string;
  /** GitHub account id of the owner. Present only when the OSN is owned. */
  owner_github_id?: number;
  output_spec?: string;
  success_evidences?: unknown[];
  graph?: {
    parent_osn_ids?: string[];
    child_osn_ids?: string[];
    standard_ancestor_osn_ids?: string[];
  };
};

export type OsngPack = {
  root_osn_id: string;
  nodes: OsngNode[];
};

/** Samples garden id — packs opened from here are not Git-writable. */
export const PACK_GARDEN_SAMPLES = "samples";

/** True when packGardenId refers to a connected Git garden (Phase 4+ writes). */
export function isGitPackGardenId(
  packGardenId: string | null | undefined
): boolean {
  const id = String(packGardenId || "").trim();
  return Boolean(id) && id !== PACK_GARDEN_SAMPLES;
}

/**
 * Default Lexiom profile / gallery medium for Tegria ephemeral packs.
 * Flip these when Tegria gains an explicit Document | Software control.
 */
export const DEFAULT_EPHEMERAL_REALIZE_PROFILE = "software_coding_agent";
export const DEFAULT_EPHEMERAL_PROPOSE_MEDIUM = "software";

/** Profiles Tegria may overwrite with the ephemeral default. */
const REPLACEABLE_REALIZE_PROFILES = new Set(["", "document_agent"]);

/**
 * Ensure the pack root carries a target_tool_profile so prepare does not use
 * document_agent. Overwrites missing or document_agent; leaves other profiles.
 */
export function ensurePackRealizeProfile(
  pack: OsngPack,
  profile: string = DEFAULT_EPHEMERAL_REALIZE_PROFILE
): OsngPack {
  const rootId = String(pack.root_osn_id || "").trim();
  const nextProfile = profile.trim();
  if (!rootId || !nextProfile) return pack;
  const nodes = pack.nodes.map((node) => {
    if (String(node.id || "").trim() !== rootId) return node;
    const prior =
      node.compilation && typeof node.compilation === "object"
        ? (node.compilation as Record<string, unknown>)
        : {};
    const existing = String(prior.target_tool_profile || "").trim();
    if (existing === nextProfile) return node;
    if (existing && !REPLACEABLE_REALIZE_PROFILES.has(existing)) return node;
    return {
      ...node,
      compilation: {
        ...prior,
        can_be_compilation_root: true,
        target_tool_profile: nextProfile,
      },
    };
  });
  return { ...pack, nodes };
}

export type SampleRevision = "current" | "earlier";

export type SessionSample = {
  osnId: string;
  runId: string;
  /** OSNs that came back together on this realization, including cited volumes. */
  cohortOsnIds: string[];
  approved: boolean;
  revision: SampleRevision;
  evidenceId: string;
  kind: string;
  artifactUrl: string | null;
  mediaType: string | null;
  notes: string | null;
  sudUrl: string | null;
  sudText: string | null;
  sudMediaKind: "software" | "document" | null;
  sudError: string | null;
};

export type DoeMark = "none" | "pending" | "approved" | "rejected";

export function packNodeIds(pack: OsngPack | null): string[] {
  if (!pack) return [];
  return pack.nodes
    .map((n) => String(n.id || "").trim())
    .filter(Boolean);
}

export function nativeMemberIds(pack: OsngPack | null): string[] {
  if (!pack) return [];
  const byId = new Map<string, OsngNode>();
  for (const node of pack.nodes) {
    const id = String(node.id || "").trim();
    if (id) byId.set(id, node);
  }
  const root = pack.root_osn_id && byId.has(pack.root_osn_id)
    ? pack.root_osn_id
    : [...byId.keys()][0];
  if (!root) return [];
  const index = buildChildrenIndex(byId.values());
  const out: string[] = [];
  const seen = new Set<string>();
  const queue = [root];
  while (queue.length) {
    const id = queue.shift() as string;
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

export function nodeById(pack: OsngPack | null, osnId: string): OsngNode | null {
  if (!pack) return null;
  return pack.nodes.find((n) => String(n.id || "") === osnId) || null;
}

export function ownerOf(pack: OsngPack | null, osnId: string): string {
  const raw = nodeById(pack, osnId)?.owner;
  const name = typeof raw === "string" ? raw.trim() : "";
  return name || "Owner";
}

export function doeTextOf(node: OsngNode | null): string {
  const evidences = Array.isArray(node?.success_evidences)
    ? node.success_evidences
    : [];
  const first = evidences[0] as { inspection_prompt?: string } | undefined;
  return String(first?.inspection_prompt || "").trim();
}

export function outputSpecOf(node: OsngNode | null): string {
  return String(node?.output_spec || "");
}

/** Write plain-text outcome edits back onto the pack. Returns the same pack when nothing changed. */
export function withOutcomeText(
  pack: OsngPack,
  osnId: string,
  field: "output_spec" | "doe",
  text: string
): OsngPack {
  let changed = false;
  const nodes = pack.nodes.map((node) => {
    if (String(node.id || "") !== osnId) return node;
    if (field === "output_spec") {
      const next = text;
      if (String(node.output_spec || "") === next) return node;
      changed = true;
      return { ...node, output_spec: next };
    }
    const evidences = Array.isArray(node.success_evidences)
      ? [...node.success_evidences]
      : [];
    const first = (evidences[0] || {}) as Record<string, unknown>;
    const prev = String(first.inspection_prompt || "");
    if (prev === text && evidences.length > 0) return node;
    changed = true;
    const updated = { ...first, inspection_prompt: text };
    if (!updated.evidence_id) updated.evidence_id = "ev.direct.screen_shot.1";
    if (!updated.kind) updated.kind = "SCREEN-SHOT";
    if (evidences.length === 0) evidences.push(updated);
    else evidences[0] = updated;
    return { ...node, success_evidences: evidences };
  });
  if (!changed) return pack;
  return { ...pack, nodes };
}

export function applyLiveOutcomes(
  pack: OsngPack,
  live: Record<string, { output_spec?: string; doe?: string }>
): OsngPack {
  let next = pack;
  for (const [osnId, fields] of Object.entries(live)) {
    if (typeof fields.output_spec === "string") {
      next = withOutcomeText(next, osnId, "output_spec", fields.output_spec);
    }
    if (typeof fields.doe === "string") {
      next = withOutcomeText(next, osnId, "doe", fields.doe);
    }
  }
  return next;
}

/**
 * An edit of the open pack marks every sample from realizations that involved
 * this pack (the open volume and cited volumes that came back with it).
 */
export function markInvolvedEarlier(
  samples: Record<string, SessionSample>,
  openPackIds: string[]
): Record<string, SessionSample> {
  const open = new Set(openPackIds);
  const runIds = new Set<string>();
  for (const sample of Object.values(samples)) {
    if (sample.cohortOsnIds.some((id) => open.has(id))) runIds.add(sample.runId);
  }
  if (runIds.size === 0) return samples;
  let changed = false;
  const next: Record<string, SessionSample> = {};
  for (const [id, sample] of Object.entries(samples)) {
    if (runIds.has(sample.runId) && sample.revision !== "earlier") {
      next[id] = { ...sample, revision: "earlier" };
      changed = true;
    } else {
      next[id] = sample;
    }
  }
  return changed ? next : samples;
}

export function doePresentation(sample: SessionSample | undefined): {
  mark: DoeMark;
  stale: boolean;
  clickable: boolean;
} {
  if (!sample) return { mark: "none", stale: true, clickable: false };
  const mark: DoeMark = sample.approved ? "approved" : "pending";
  const stale = sample.revision === "earlier";
  return { mark, stale, clickable: !stale };
}

export function volumePresentation(
  memberIds: string[],
  samples: Record<string, SessionSample>
): "hidden" | "pending" | "approved" {
  const current = memberIds
    .map((id) => samples[id])
    .filter((s): s is SessionSample => !!s && s.revision === "current");
  if (current.length === 0) return "hidden";
  const allApproved = memberIds.every((id) => {
    const sample = samples[id];
    return !!sample && sample.revision === "current" && sample.approved;
  });
  return allApproved ? "approved" : "pending";
}

export function currentSamplesInOrder(
  memberIds: string[],
  samples: Record<string, SessionSample>
): SessionSample[] {
  const out: SessionSample[] = [];
  for (const id of memberIds) {
    const sample = samples[id];
    if (sample && sample.revision === "current") out.push(sample);
  }
  return out;
}

type EvidenceTarget = {
  osn_id?: string;
  evidence_id?: string;
  kind?: string;
  notes?: string;
  artifact?: { url?: string; media_type?: string; file_name?: string } | null;
};

export function samplesFromRun(args: {
  runId: string;
  cohortOsnIds: string[];
  targets: EvidenceTarget[];
  pack: OsngPack;
  sudUrl: string | null;
  sudText: string | null;
  sudMediaKind: "software" | "document" | null;
  sudError: string | null;
}): Record<string, SessionSample> {
  const byOsn = new Map<string, EvidenceTarget[]>();
  for (const target of args.targets) {
    const osnId = String(target.osn_id || "").trim();
    if (!osnId) continue;
    const list = byOsn.get(osnId) || [];
    list.push(target);
    byOsn.set(osnId, list);
  }
  const out: Record<string, SessionSample> = {};
  for (const osnId of byOsn.keys()) {
    const node = nodeById(args.pack, osnId);
    const wanted = (() => {
      const evidences = Array.isArray(node?.success_evidences)
        ? node.success_evidences
        : [];
      const first = evidences[0] as { evidence_id?: string } | undefined;
      return String(first?.evidence_id || "").trim();
    })();
    const list = byOsn.get(osnId) || [];
    const chosen =
      (wanted && list.find((t) => String(t.evidence_id || "") === wanted)) ||
      list.find((t) => t.artifact?.url) ||
      list[0];
    if (!chosen) continue;
    out[osnId] = {
      osnId,
      runId: args.runId,
      cohortOsnIds: args.cohortOsnIds,
      approved: false,
      revision: "current",
      evidenceId: String(chosen.evidence_id || wanted || ""),
      kind: String(chosen.kind || ""),
      artifactUrl: resolveGtihAbsoluteUrl(
        chosen.artifact?.url ? String(chosen.artifact.url) : null
      ),
      mediaType: chosen.artifact?.media_type
        ? String(chosen.artifact.media_type)
        : null,
      notes: chosen.notes ? String(chosen.notes) : null,
      sudUrl: args.sudUrl,
      sudText: args.sudText,
      sudMediaKind: args.sudMediaKind,
      sudError: args.sudError,
    };
  }
  return out;
}

export function replaceRunSamples(
  prev: Record<string, SessionSample>,
  incoming: Record<string, SessionSample>
): Record<string, SessionSample> {
  const next = { ...prev };
  for (const [id, sample] of Object.entries(incoming)) next[id] = sample;
  return next;
}

export function teamSampleKey(osnId: string, evidenceId: string): string {
  return `${osnId}::${evidenceId}`;
}

/**
 * Team review: one sample per required evidence. Private samplesFromRun stays
 * one-per-OSN. If any required evidence has no fetchable artifact URL, ready
 * is false and first attestation must write nothing.
 */
export function samplesFromTeamRun(args: {
  runId: string;
  cohortOsnIds: string[];
  targets: EvidenceTarget[];
  pack: OsngPack;
  requiredEvidence: Array<{ osnId: string; evidenceId: string }>;
  sudUrl: string | null;
  sudText: string | null;
  sudMediaKind: "software" | "document" | null;
  sudError: string | null;
}): { samples: Record<string, SessionSample>; ready: boolean } {
  const byKey = new Map<string, EvidenceTarget>();
  for (const target of args.targets) {
    const osnId = String(target.osn_id || "").trim();
    const evidenceId = String(target.evidence_id || "").trim();
    if (!osnId || !evidenceId) continue;
    byKey.set(teamSampleKey(osnId, evidenceId), target);
  }
  const samples: Record<string, SessionSample> = {};
  let ready = true;
  for (const row of args.requiredEvidence) {
    const osnId = String(row.osnId || "").trim();
    const evidenceId = String(row.evidenceId || "").trim();
    if (!osnId || !evidenceId) {
      ready = false;
      continue;
    }
    const chosen = byKey.get(teamSampleKey(osnId, evidenceId));
    const artifactUrl = resolveGtihAbsoluteUrl(
      chosen?.artifact?.url ? String(chosen.artifact.url) : null
    );
    if (!artifactUrl) ready = false;
    const node = nodeById(args.pack, osnId);
    const evidences = Array.isArray(node?.success_evidences)
      ? node.success_evidences
      : [];
    const spec = evidences.find(
      (item) =>
        String((item as { evidence_id?: unknown })?.evidence_id || "") ===
        evidenceId
    ) as { kind?: string } | undefined;
    samples[teamSampleKey(osnId, evidenceId)] = {
      osnId,
      runId: args.runId,
      cohortOsnIds: args.cohortOsnIds,
      approved: false,
      revision: "current",
      evidenceId,
      kind: String(chosen?.kind || spec?.kind || ""),
      artifactUrl,
      mediaType: chosen?.artifact?.media_type
        ? String(chosen.artifact.media_type)
        : null,
      notes: chosen?.notes ? String(chosen.notes) : null,
      sudUrl: args.sudUrl,
      sudText: args.sudText,
      sudMediaKind: args.sudMediaKind,
      sudError: args.sudError,
    };
  }
  return { samples, ready };
}

/** Volume OSN order, then each required evidence of that OSN. */
export function teamSamplesInOrder(
  memberIds: string[],
  requiredEvidence: Array<{ osnId: string; evidenceId: string }>,
  samples: Record<string, SessionSample>
): SessionSample[] {
  const byOsn = new Map<string, Array<{ osnId: string; evidenceId: string }>>();
  for (const row of requiredEvidence) {
    const osnId = String(row.osnId || "").trim();
    if (!osnId) continue;
    const list = byOsn.get(osnId) || [];
    list.push(row);
    byOsn.set(osnId, list);
  }
  const order = memberIds.length ? memberIds : [...byOsn.keys()];
  const seen = new Set<string>();
  const out: SessionSample[] = [];
  const pushOsn = (osnId: string) => {
    if (seen.has(osnId)) return;
    seen.add(osnId);
    for (const row of byOsn.get(osnId) || []) {
      const sample = samples[teamSampleKey(row.osnId, row.evidenceId)];
      if (sample && sample.revision === "current") out.push(sample);
    }
  };
  for (const osnId of order) pushOsn(osnId);
  for (const osnId of byOsn.keys()) pushOsn(osnId);
  return out;
}

/** DocumentView still keys samples by osnId; keep one representative per OSN. */
export function representativeSamplesByOsn(
  samples: Record<string, SessionSample>
): Record<string, SessionSample> {
  const out: Record<string, SessionSample> = {};
  for (const sample of Object.values(samples)) {
    if (!sample.osnId || out[sample.osnId]) continue;
    out[sample.osnId] = sample;
  }
  return out;
}
