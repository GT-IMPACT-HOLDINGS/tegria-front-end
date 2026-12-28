/**
 * Parse package-root OSN YAML + manifest into StoreGarden / volume envelopes.
 * Mirrors GTIH lib/osngStore.js garden derivation (client-side).
 */

import { dump as yamlDump, load as yamlLoad } from "js-yaml";
import type {
  StoreGarden,
  StoreGardenEdge,
  StoreGardenNode,
  StoreGardenVolume,
  StoreManifestOsnEntry,
  StorePackageManifest,
  StoreVolumeEnvelope,
} from "../osngStoreClient";
import {
  OSN_SCHEMA_VERSION_CURRENT,
  buildChildrenIndex,
  childrenOf as derivedChildrenOf,
  graphForWrite0_4,
  normalizeOsnForRead,
  parentsOf as graphParentsOf,
  standardsOf as graphStandardsOf,
  stringIds,
} from "../osngGraph";
import type { OsngNode, OsngPack } from "../packSession";

const OSN_ID_RE = /^[a-z0-9][a-z0-9._-]*\.osn$/i;
const OSN_YAML_RE = /^(.+)\.osn\.yaml$/i;

/** Legacy / unversioned manifests — integrity inventory not enforced. */
export const MANIFEST_VERSION_LEGACY = 1;
/** Inventory + relationship mirror; membership/graph checks run on load. */
export const MANIFEST_VERSION_INVENTORY = 2;

/**
 * TODO(v0.3): Close the disintegrity hole — manifests with
 * `manifest_version` < 2 skip membership/relationship checks, so external
 * YAML↔manifest drift can go undetected. In v0.3 require upgrade to v2+
 * (or equivalent checks on all versions) so this vulnerability is closed.
 */

export type RawOsn = Record<string, unknown> & {
  id?: string;
  schema_version?: unknown;
  title?: string;
  owner?: unknown;
  owner_github_id?: unknown;
  output_spec?: unknown;
  success_evidences?: unknown;
  graph?: {
    parent_osn_ids?: unknown;
    child_osn_ids?: unknown;
    standard_ancestor_osn_ids?: unknown;
  };
};

export type PackageRootFiles = {
  manifestText: string;
  /** filename → yaml text */
  osnYamlByName: Record<string, string>;
};

/** Path + UTF-8 body for a package-root file commit. */
export type PackageFileUpdate = {
  path: string;
  content: string;
};

export function defaultOsnYamlFileName(osnId: string): string {
  const id = String(osnId || "").trim();
  const base = id.replace(/\.osn$/i, "");
  return `${base}.osn.yaml`;
}

export function effectiveManifestVersion(
  manifest: Pick<StorePackageManifest, "manifest_version">
): number {
  const v = manifest.manifest_version;
  if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
  return MANIFEST_VERSION_LEGACY;
}

export function serializeManifest(manifest: StorePackageManifest): string {
  const version = effectiveManifestVersion(manifest);
  const body: Record<string, unknown> = {
    manifest_version: version,
    id: manifest.id,
    title: manifest.title,
    root_osn_id: manifest.root_osn_id,
  };
  if (manifest.description != null) body.description = manifest.description;
  if (manifest.glyph !== undefined) body.glyph = manifest.glyph;
  if (manifest.target_tool_profile !== undefined) {
    body.target_tool_profile = manifest.target_tool_profile;
  }
  if (manifest.medium !== undefined) body.medium = manifest.medium;
  if (version >= MANIFEST_VERSION_INVENTORY && Array.isArray(manifest.osns)) {
    body.osns = manifest.osns;
  }
  return `${JSON.stringify(body, null, 2)}\n`;
}

export function serializeOsnYaml(osn: RawOsn): string {
  const forWrite: RawOsn = {
    ...osn,
    schema_version: OSN_SCHEMA_VERSION_CURRENT,
    graph: graphForWrite0_4(osn.graph || undefined),
  };
  return yamlDump(forWrite, {
    lineWidth: 100,
    noRefs: true,
    quotingType: '"',
    forceQuotes: false,
    sortKeys: false,
  });
}

/**
 * Merge cockpit pack node fields into the full on-disk RawOsn (preserves
 * extra YAML keys the lean pack envelope does not carry).
 */
export function mergePackNodeIntoRaw(raw: RawOsn | undefined, node: OsngNode): RawOsn {
  const id = String(node.id || raw?.id || "").trim();
  const base: RawOsn = raw ? { ...raw } : { id };
  base.id = id;
  if (typeof node.title === "string") base.title = node.title;
  if (typeof node.owner === "string") base.owner = node.owner;
  if (node.output_spec !== undefined) base.output_spec = node.output_spec;
  if (node.success_evidences !== undefined) {
    base.success_evidences = node.success_evidences;
  }
  if (node.graph && typeof node.graph === "object") {
    base.graph = graphForWrite0_4({
      parent_osn_ids: stringIds(node.graph.parent_osn_ids),
      standard_ancestor_osn_ids: stringIds(node.graph.standard_ancestor_osn_ids),
    });
  }
  for (const [key, value] of Object.entries(node)) {
    if (
      key === "id" ||
      key === "package_id" ||
      key === "title" ||
      key === "owner" ||
      key === "output_spec" ||
      key === "success_evidences" ||
      key === "graph"
    ) {
      continue;
    }
    if (value !== undefined) (base as Record<string, unknown>)[key] = value;
  }
  return base;
}

/** Pack-relevant fields only — avoids rewriting YAML for formatting noise. */
function packRelevantFingerprint(osn: RawOsn | OsngNode): string {
  const graph =
    osn.graph && typeof osn.graph === "object"
      ? (osn.graph as {
          parent_osn_ids?: unknown;
          child_osn_ids?: unknown;
          standard_ancestor_osn_ids?: unknown;
        })
      : undefined;
  return JSON.stringify({
    title: typeof osn.title === "string" ? osn.title : "",
    owner: typeof osn.owner === "string" ? osn.owner : "",
    owner_github_id: finiteGithubId(osn.owner_github_id),
    output_spec: osn.output_spec ?? "",
    success_evidences: osn.success_evidences ?? [],
    graph: graphForWrite0_4(graph),
  });
}

/** Finite numeric GitHub id, or null when the OSN is unowned. */
export function finiteGithubId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

/**
 * Build a manifest_version 2 inventory from the full on-disk package map
 * (paths + native/standard graph mirror).
 */
export function buildInventoryManifest(
  base: StorePackageManifest,
  byId: Map<string, RawOsn>,
  fileNameById: Map<string, string>
): StorePackageManifest {
  const childrenIndex = buildChildrenIndex(byId.values());
  const osns: StoreManifestOsnEntry[] = [];
  for (const [id, osn] of byId) {
    osns.push({
      id,
      path: fileNameById.get(id) || defaultOsnYamlFileName(id),
      graph: {
        parent_osn_ids: parentsOf(osn),
        // Derived sibling lists for board convenience — not authored YAML.
        child_osn_ids: derivedChildrenOf(id, childrenIndex),
        standard_ancestor_osn_ids: standardsOf(osn),
      },
    });
  }
  osns.sort((a, b) => a.id.localeCompare(b.id));
  return {
    ...base,
    manifest_version: MANIFEST_VERSION_INVENTORY,
    osns,
  };
}

/**
 * Build package-root file updates for OSNs present in `pack`, merged onto
 * the last-loaded package snapshot. Does not delete OSNs absent from the pack
 * (volume packs are subsets of the package).
 *
 * Any Tegria commit also upgrades legacy manifests (v1 / unversioned) to v2
 * inventory and refreshes the osns[] graph mirror when it drifts.
 */
export function packageFileUpdatesFromPack(args: {
  pack: OsngPack;
  manifest: StorePackageManifest;
  byId: Map<string, RawOsn>;
  /** OSN id → existing filename at package root */
  fileNameById: Map<string, string>;
  /** Prior committed text by path (for diff); missing → treat as new */
  priorTextByPath?: Record<string, string>;
  /**
   * Ownership backstop: when set, OSNs whose on-disk YAML is owned
   * (`owner_github_id`) by a different GitHub account are never rewritten.
   */
  actorGithubId?: number | null;
}): { updates: PackageFileUpdate[]; changedIds: string[]; manifest: StorePackageManifest } {
  const prior = args.priorTextByPath || {};
  const updates: PackageFileUpdate[] = [];
  const changedIds: string[] = [];
  const nextById = new Map(args.byId);
  const nextNames = new Map(args.fileNameById);
  const actor =
    typeof args.actorGithubId === "number" && Number.isFinite(args.actorGithubId)
      ? args.actorGithubId
      : null;

  for (const node of args.pack.nodes || []) {
    const id = String(node.id || "").trim();
    if (!id || !OSN_ID_RE.test(id)) continue;
    const existing = nextById.get(id);
    if (actor != null && existing && ownedByOther(existing, actor)) continue;
    const merged = mergePackNodeIntoRaw(existing, node);
    const path = nextNames.get(id) || defaultOsnYamlFileName(id);
    nextById.set(id, merged);
    nextNames.set(id, path);
    const isNew = !existing || prior[path] == null;
    if (
      !isNew &&
      packRelevantFingerprint(existing) === packRelevantFingerprint(merged)
    ) {
      continue;
    }
    updates.push({ path, content: serializeOsnYaml(merged) });
    changedIds.push(id);
  }

  const inventory = buildInventoryManifest(args.manifest, nextById, nextNames);
  const manifestText = serializeManifest(inventory);
  if (prior["manifest.json"] !== manifestText) {
    updates.push({ path: "manifest.json", content: manifestText });
  }

  return { updates, changedIds, manifest: inventory };
}

/** Collision check before adopt: existing id or filename blocks. */
export function findAdoptCollisions(args: {
  pack: OsngPack;
  byId: Map<string, RawOsn>;
  fileNameById: Map<string, string>;
}): string[] {
  const problems: string[] = [];
  const usedPaths = new Set(args.fileNameById.values());
  for (const node of args.pack.nodes || []) {
    const id = String(node.id || "").trim();
    if (!id) continue;
    const path = defaultOsnYamlFileName(id);
    if (args.byId.has(id)) {
      problems.push(`OSN id already exists in package: ${id}`);
    }
    if (usedPaths.has(path)) {
      problems.push(`File already exists at package root: ${path}`);
    }
  }
  return [...new Set(problems)];
}

/**
 * Adopt file set: write new pack OSN YAML files and a v2 manifest that
 * inventories existing package OSNs plus the adopted ones.
 */
export function packageFilesForAdopt(args: {
  pack: OsngPack;
  packageId: string;
  title: string;
  baseManifest?: StorePackageManifest | null;
  existingById?: Map<string, RawOsn>;
  existingFileNameById?: Map<string, string>;
}): { updates: PackageFileUpdate[]; manifest: StorePackageManifest } {
  const byId = new Map(args.existingById || []);
  const fileNameById = new Map(args.existingFileNameById || []);
  const updates: PackageFileUpdate[] = [];

  for (const node of args.pack.nodes || []) {
    const id = String(node.id || "").trim();
    if (!id || !OSN_ID_RE.test(id)) continue;
    const merged = mergePackNodeIntoRaw(byId.get(id), node);
    const path = fileNameById.get(id) || defaultOsnYamlFileName(id);
    byId.set(id, merged);
    fileNameById.set(id, path);
    updates.push({ path, content: serializeOsnYaml(merged) });
  }

  const base: StorePackageManifest = {
    id: args.packageId,
    title: args.title,
    // Keep existing package root unless the package was empty.
    root_osn_id:
      args.baseManifest?.root_osn_id && byId.has(args.baseManifest.root_osn_id)
        ? args.baseManifest.root_osn_id
        : args.pack.root_osn_id,
    description: args.baseManifest?.description,
    glyph: args.baseManifest?.glyph,
    target_tool_profile: args.baseManifest?.target_tool_profile,
    medium: args.baseManifest?.medium,
  };
  const manifest = buildInventoryManifest(base, byId, fileNameById);
  updates.push({
    path: "manifest.json",
    content: serializeManifest(manifest),
  });
  return { updates, manifest };
}

export class PackageCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackageCodecError";
  }
}

export function labelFromOsn(osn: RawOsn): string {
  if (typeof osn.title === "string" && osn.title.trim()) {
    return osn.title.trim();
  }
  const spec = String(osn.output_spec || "");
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
  return String(osn.id || "Untitled OSN");
}

function parentsOf(osn: RawOsn): string[] {
  return graphParentsOf(osn);
}

function standardsOf(osn: RawOsn): string[] {
  return graphStandardsOf(osn);
}

function isVolumeRoot(osn: RawOsn): boolean {
  return parentsOf(osn).length === 0;
}

export function collectVolumeMemberIds(
  rootId: string,
  byId: Map<string, RawOsn>,
  childrenIndex?: Map<string, string[]>
): string[] {
  const root = String(rootId || "");
  if (!byId.has(root)) return [];
  const index = childrenIndex || buildChildrenIndex(byId.values());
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
    for (const child of derivedChildrenOf(id, index)) {
      if (byId.has(child) && !seen.has(child)) queue.push(child);
    }
  }
  return out;
}

/** True when the on-disk OSN is owned by a GitHub account other than `actor`. */
export function ownedByOther(osn: RawOsn, actor: number): boolean {
  const id = finiteGithubId(osn.owner_github_id);
  return id != null && id !== actor;
}

function ownedGithubId(osn: RawOsn): { owner_github_id: number } | Record<string, never> {
  const id = finiteGithubId(osn.owner_github_id);
  return id == null ? {} : { owner_github_id: id };
}

function leanNode(
  osn: RawOsn,
  packageId: string,
  childrenIndex: Map<string, string[]>
): StoreGardenNode {
  const id = String(osn.id);
  return {
    id,
    title: labelFromOsn(osn),
    package_id: packageId,
    owner: typeof osn.owner === "string" ? osn.owner : "",
    ...ownedGithubId(osn),
    graph: {
      parent_osn_ids: parentsOf(osn),
      child_osn_ids: derivedChildrenOf(id, childrenIndex),
      standard_ancestor_osn_ids: standardsOf(osn),
    },
    output_spec: String(osn.output_spec || ""),
    success_evidences: Array.isArray(osn.success_evidences)
      ? osn.success_evidences
      : [],
  };
}

function parseManifestOsnEntries(raw: unknown): StoreManifestOsnEntry[] {
  if (!Array.isArray(raw)) {
    throw new PackageCodecError(
      "manifest.json manifest_version >= 2 requires an osns array."
    );
  }
  const out: StoreManifestOsnEntry[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") {
      throw new PackageCodecError("manifest.json osns entries must be objects.");
    }
    const r = row as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const path = String(r.path || "").trim();
    if (!id || !OSN_ID_RE.test(id)) {
      throw new PackageCodecError(
        `manifest.json osns entry has invalid id: ${id || "(empty)"}`
      );
    }
    if (!path) {
      throw new PackageCodecError(
        `manifest.json osns entry for ${id} is missing path.`
      );
    }
    const entry: StoreManifestOsnEntry = { id, path };
    if (r.graph && typeof r.graph === "object") {
      const g = r.graph as Record<string, unknown>;
      // Ignore authored child_osn_ids in manifest; parents + standards only.
      entry.graph = {
        parent_osn_ids: stringIds(g.parent_osn_ids),
        child_osn_ids: [],
        standard_ancestor_osn_ids: stringIds(g.standard_ancestor_osn_ids),
      };
    }
    out.push(entry);
  }
  return out;
}

export function parseManifest(text: string): StorePackageManifest {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PackageCodecError("manifest.json is not valid JSON.");
  }
  if (!data || typeof data !== "object") {
    throw new PackageCodecError("manifest.json must be a JSON object.");
  }
  const m = data as Record<string, unknown>;
  const id = String(m.id || "").trim();
  const title = String(m.title || "").trim();
  // Empty root_osn_id is a day-zero garden; buildGardenFromPackageRoot
  // rejects it once any *.osn.yaml exists.
  const root_osn_id = String(m.root_osn_id || "").trim();
  if (!id || !title) {
    throw new PackageCodecError("manifest.json must include id and title.");
  }

  let manifest_version = MANIFEST_VERSION_LEGACY;
  if (m.manifest_version !== undefined && m.manifest_version !== null) {
    const v = Number(m.manifest_version);
    if (!Number.isFinite(v) || v < 1) {
      throw new PackageCodecError(
        "manifest.json manifest_version must be a number >= 1."
      );
    }
    manifest_version = Math.floor(v);
  }

  const parsed: StorePackageManifest = {
    manifest_version,
    id,
    title,
    description:
      typeof m.description === "string" ? m.description : undefined,
    glyph: typeof m.glyph === "string" ? m.glyph : m.glyph === null ? null : undefined,
    root_osn_id,
    target_tool_profile:
      typeof m.target_tool_profile === "string"
        ? m.target_tool_profile
        : m.target_tool_profile === null
          ? null
          : undefined,
    medium:
      typeof m.medium === "string"
        ? m.medium
        : m.medium === null
          ? null
          : undefined,
  };

  if (manifest_version >= MANIFEST_VERSION_INVENTORY) {
    parsed.osns = parseManifestOsnEntries(m.osns);
  }

  return parsed;
}

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].map(String).sort();
  const right = [...b].map(String).sort();
  return left.every((v, i) => v === right[i]);
}

/**
 * For manifest_version >= 2: alarm if inventory paths / ids / graph mirrors
 * disagree with on-disk OSN YAML. Legacy (version < 2) is skipped.
 */
export function assertManifestIntegrity(args: {
  manifest: StorePackageManifest;
  byId: Map<string, RawOsn>;
  fileNameById: Map<string, string>;
}): void {
  const version = effectiveManifestVersion(args.manifest);
  // TODO(v0.3): do not skip — close the v1 disintegrity hole (see module note).
  if (version < MANIFEST_VERSION_INVENTORY) return;

  const osns = args.manifest.osns;
  if (!osns || osns.length === 0) {
    if (args.byId.size === 0) return;
    throw new PackageCodecError(
      "Manifest integrity alarm: manifest_version >= 2 but osns inventory is empty."
    );
  }

  const problems: string[] = [];
  const listedIds = new Set<string>();
  const listedPaths = new Set<string>();

  for (const entry of osns) {
    listedIds.add(entry.id);
    listedPaths.add(entry.path);
    const file = args.byId.get(entry.id);
    if (!file) {
      problems.push(
        `manifest lists OSN ${entry.id} at ${entry.path}, but no matching *.osn.yaml was loaded`
      );
      continue;
    }
    const actualPath = args.fileNameById.get(entry.id);
    if (actualPath && actualPath !== entry.path) {
      problems.push(
        `OSN ${entry.id}: manifest path "${entry.path}" ≠ on-disk "${actualPath}"`
      );
    }
    if (entry.graph) {
      // osn/0.4: compare parent + standard only (child lists are derived, not authored).
      if (
        !sameIdSet(entry.graph.parent_osn_ids, parentsOf(file)) ||
        !sameIdSet(
          entry.graph.standard_ancestor_osn_ids,
          standardsOf(file)
        )
      ) {
        problems.push(
          `OSN ${entry.id}: manifest graph (parent/standard links) ≠ YAML graph`
        );
      }
    }
  }

  for (const [id, path] of args.fileNameById) {
    if (!listedIds.has(id)) {
      problems.push(
        `on-disk OSN ${id} (${path}) is missing from manifest osns inventory`
      );
    }
  }

  if (problems.length) {
    throw new PackageCodecError(
      `Manifest integrity alarm (manifest_version ${version}):\n- ${problems.join(
        "\n- "
      )}`
    );
  }
}

export function parseOsnYaml(filename: string, text: string): RawOsn {
  let data: unknown;
  try {
    data = yamlLoad(text);
  } catch (e) {
    throw new PackageCodecError(
      `Failed to parse ${filename}: ${
        e instanceof Error ? e.message : String(e)
      }`
    );
  }
  if (!data || typeof data !== "object") {
    throw new PackageCodecError(`${filename} must contain a YAML object.`);
  }
  const osn = data as RawOsn;
  const id = String(osn.id || "").trim();
  if (!id || !OSN_ID_RE.test(id)) {
    throw new PackageCodecError(
      `${filename} has invalid or missing OSN id (expected *.osn).`
    );
  }
  // Legacy 0.3 dual-write: strip authored child_osn_ids on read.
  return normalizeOsnForRead(osn);
}

export function isOsnYamlFilename(name: string): boolean {
  return OSN_YAML_RE.test(name);
}

/**
 * Validate package root shape and build a StoreGarden for one package repo.
 */
export function buildGardenFromPackageRoot(
  files: PackageRootFiles
): {
  manifest: StorePackageManifest;
  garden: StoreGarden;
  byId: Map<string, RawOsn>;
  fileNameById: Map<string, string>;
  textByPath: Record<string, string>;
} {
  if (!files.manifestText.trim()) {
    throw new PackageCodecError(
      "Not an OSNG package repo: missing manifest.json at repository root."
    );
  }
  const manifest = parseManifest(files.manifestText);
  const yamlNames = Object.keys(files.osnYamlByName);
  if (yamlNames.length === 0 && manifest.root_osn_id) {
    throw new PackageCodecError(
      "Not an OSNG package repo: need at least one *.osn.yaml at repository root."
    );
  }
  const byId = new Map<string, RawOsn>();
  const fileNameById = new Map<string, string>();
  const textByPath: Record<string, string> = {
    "manifest.json": files.manifestText,
  };
  for (const [name, text] of Object.entries(files.osnYamlByName)) {
    const osn = parseOsnYaml(name, text);
    const id = String(osn.id);
    if (byId.has(id)) {
      throw new PackageCodecError(`Duplicate OSN id in package: ${osn.id}`);
    }
    byId.set(id, osn);
    fileNameById.set(id, name);
    textByPath[name] = text;
  }

  if (byId.size > 0 && !manifest.root_osn_id) {
    throw new PackageCodecError(
      "manifest.json must include root_osn_id once the package has *.osn.yaml files."
    );
  }
  if (manifest.root_osn_id && !byId.has(manifest.root_osn_id)) {
    throw new PackageCodecError(
      `manifest root_osn_id "${manifest.root_osn_id}" not found among *.osn.yaml files.`
    );
  }

  assertManifestIntegrity({ manifest, byId, fileNameById });

  const packageId = manifest.id;
  const childrenIndex = buildChildrenIndex(byId.values());
  const nodes: StoreGardenNode[] = [];
  const volumes: StoreGardenVolume[] = [];
  const edges: StoreGardenEdge[] = [];
  const edgeSeen = new Set<string>();

  function pushEdge(kind: "native" | "standard", from: string, to: string) {
    const key = `${kind}|${from}|${to}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ kind, from, to });
  }

  for (const osn of byId.values()) {
    const id = String(osn.id);
    nodes.push(leanNode(osn, packageId, childrenIndex));
    for (const child of derivedChildrenOf(id, childrenIndex)) {
      if (byId.has(child)) pushEdge("native", id, child);
    }
    for (const std of standardsOf(osn)) {
      pushEdge("standard", id, std);
    }
    if (isVolumeRoot(osn)) {
      const memberIds = collectVolumeMemberIds(id, byId, childrenIndex);
      volumes.push({
        volume_root_id: id,
        package_id: packageId,
        label: labelFromOsn(osn),
        osn_ids: memberIds,
      });
    }
  }

  volumes.sort((a, b) => {
    const pc = a.package_id.localeCompare(b.package_id);
    if (pc !== 0) return pc;
    return a.label.localeCompare(b.label);
  });
  nodes.sort((a, b) => a.id.localeCompare(b.id));

  return {
    manifest,
    byId,
    fileNameById,
    textByPath,
    garden: {
      status: "ok",
      packages: [manifest],
      nodes,
      volumes,
      edges,
    },
  };
}

export function buildVolumeEnvelope(
  volumeRootId: string,
  packageId: string,
  byId: Map<string, RawOsn>
): StoreVolumeEnvelope {
  const rootId = String(volumeRootId || "").trim();
  if (!OSN_ID_RE.test(rootId)) {
    throw new PackageCodecError(`Invalid volume_root_id: ${rootId}`);
  }
  const root = byId.get(rootId);
  if (!root) {
    throw new PackageCodecError(`Volume not found: ${rootId}`);
  }
  if (!isVolumeRoot(root)) {
    throw new PackageCodecError(`Not a volume root: ${rootId}`);
  }
  const childrenIndex = buildChildrenIndex(byId.values());
  const memberIds = collectVolumeMemberIds(rootId, byId, childrenIndex);
  return {
    status: "ok",
    package_id: packageId,
    root_osn_id: rootId,
    nodes: memberIds.map((id) =>
      leanNode(byId.get(id) as RawOsn, packageId, childrenIndex)
    ),
  };
}

/**
 * Manifest as cache: recompute manifest.json (v2 inventory) from the complete
 * root `*.osn.yaml` set. Package metadata (id, title, glyph, …) comes from
 * `baseManifest`; `root_osn_id` falls back to the first volume root if the
 * base root no longer exists.
 */
export function rebuildManifestFromYaml(args: {
  baseManifest: StorePackageManifest;
  osnYamlByName: Record<string, string>;
}): { manifest: StorePackageManifest; manifestText: string } {
  const byId = new Map<string, RawOsn>();
  const fileNameById = new Map<string, string>();
  for (const [name, text] of Object.entries(args.osnYamlByName)) {
    const osn = parseOsnYaml(name, text);
    const id = String(osn.id);
    if (byId.has(id)) {
      throw new PackageCodecError(`Duplicate OSN id in package: ${id}`);
    }
    byId.set(id, osn);
    fileNameById.set(id, name);
  }
  if (byId.size === 0) {
    throw new PackageCodecError(
      "Sync would leave the package without any *.osn.yaml files."
    );
  }
  let rootId = args.baseManifest.root_osn_id;
  if (!byId.has(rootId)) {
    const roots = [...byId.values()]
      .filter(isVolumeRoot)
      .map((o) => String(o.id))
      .sort();
    rootId = roots[0] || [...byId.keys()].sort()[0];
  }
  const manifest = buildInventoryManifest(
    { ...args.baseManifest, root_osn_id: rootId },
    byId,
    fileNameById
  );
  return { manifest, manifestText: serializeManifest(manifest) };
}
