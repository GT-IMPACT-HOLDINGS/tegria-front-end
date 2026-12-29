/**
 * Thin Tegria client for the portable OSNG Store (read-only v1).
 * Base URL via OSNG_STORE_BASE_URL / resolveOsngStoreBaseUrl — not hard-wired to GTIH paths beyond the default.
 */

import { resolveOsngStoreBaseUrl } from "../deployTarget";

/** OSN inventory row in manifest_version >= 2 (path + relationship mirror). */
export type StoreManifestOsnEntry = {
  id: string;
  /** Repo-relative path to the `*.osn.yaml` file. */
  path: string;
  graph?: {
    parent_osn_ids: string[];
    /** Runtime-derived only (osn/0.4); not authored YAML. */
    child_osn_ids: string[];
    standard_ancestor_osn_ids: string[];
  };
};

export type StorePackageManifest = {
  /**
   * Schema version. Missing / 1 = legacy package descriptor (no integrity
   * inventory). >= 2 = inventory + relationship mirror; Tegria dual-writes and
   * alarms on drift vs YAML.
   */
  manifest_version?: number;
  id: string;
  title: string;
  description?: string;
  glyph?: string | null;
  root_osn_id: string;
  target_tool_profile?: string | null;
  medium?: string | null;
  /** Present when manifest_version >= 2. */
  osns?: StoreManifestOsnEntry[];
};

export type StoreGardenNode = {
  id: string;
  title: string;
  package_id: string;
  owner?: string;
  /** GitHub account id of the owner. Present only when the OSN is owned. */
  owner_github_id?: number;
  graph: {
    parent_osn_ids: string[];
    /** Runtime-derived children for board/tree walks — not authoritative YAML. */
    child_osn_ids: string[];
    standard_ancestor_osn_ids: string[];
  };
  output_spec?: string;
  success_evidences?: unknown[];
};

export type StoreGardenVolume = {
  volume_root_id: string;
  package_id: string;
  label: string;
  osn_ids: string[];
};

export type StoreGardenEdge = {
  kind: "native" | "standard";
  from: string;
  to: string;
};

export type StoreGarden = {
  status: string;
  packages: StorePackageManifest[];
  nodes: StoreGardenNode[];
  volumes: StoreGardenVolume[];
  edges: StoreGardenEdge[];
};

export type StoreVolumeEnvelope = {
  status: string;
  package_id: string;
  root_osn_id: string;
  nodes: StoreGardenNode[];
};

export class OsngStoreError extends Error {
  status: number;
  detail?: string;

  constructor(message: string, opts: { status: number; detail?: string }) {
    super(message);
    this.name = "OsngStoreError";
    this.status = opts.status;
    this.detail = opts.detail;
  }
}

async function storeFetch(path: string): Promise<Response> {
  const base = resolveOsngStoreBaseUrl();
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  let res: Response;
  try {
    res = await fetch(url, { method: "GET" });
  } catch (e) {
    throw new OsngStoreError(
      e instanceof Error ? e.message : "OSNG store network error",
      { status: 0 }
    );
  }
  return res;
}

async function storeJson<T>(path: string): Promise<T> {
  const res = await storeFetch(path);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { detail: text };
  }
  if (!res.ok) {
    const detail =
      body && typeof body === "object" && "detail" in body
        ? String((body as { detail?: unknown }).detail || "")
        : text;
    throw new OsngStoreError(detail || `OSNG store HTTP ${res.status}`, {
      status: res.status,
      detail,
    });
  }
  return body as T;
}

export async function getGarden(): Promise<StoreGarden> {
  return storeJson<StoreGarden>("/garden");
}

export async function getVolume(
  volumeRootId: string
): Promise<StoreVolumeEnvelope> {
  const id = encodeURIComponent(String(volumeRootId || "").trim());
  return storeJson<StoreVolumeEnvelope>(`/volumes/${id}`);
}

export function formatStoreError(err: unknown): string {
  if (err instanceof OsngStoreError) {
    return `OSNG store failed: ${err.detail || err.message}${
      err.status ? ` (HTTP ${err.status})` : ""
    }`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
