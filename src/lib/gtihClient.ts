/**
 * Thin Tegria facade over the GTIH SDK.
 * Connectivity (host, port, paths, CA module) lives only in gtih-sdk.js.
 * Which GTIH host is chosen via DEPLOY_TARGET / GTIH_SDK_URL env vars resolved in src/deployTarget.ts.
 */

import { resolveGtihAbsoluteUrl, resolveGtihSdkUrl } from "../deployTarget";
import type { OsngPack } from "./packSession";

export { resolveGtihAbsoluteUrl, resolveGtihSdkUrl };

export type OsngProposeResult = {
  status?: string;
  root_osn_id: string;
  nodes: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
};

export type ProposeStartResult = {
  status: string;
  run_id: string;
  session_id?: string;
  ca_session?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  detail?: string;
};

export type ProposeStatusResult = {
  status: string;
  run_id: string;
  envelope?: OsngProposeResult;
  root_osn_id?: string;
  nodes?: Array<Record<string, unknown>>;
  detail?: string;
  debug?: unknown;
  meta?: Record<string, unknown>;
  reply?: string;
  contract?: string;
  proposal_warning?: unknown;
};

export type RealizeHandoff = {
  run_id?: string;
  plugin_id?: string;
  compilation_root_osn_id?: string;
  subgraph?: Array<{ id?: string; osn_id?: string }>;
};

export type RealizeUntilDoneResult = {
  handoff: RealizeHandoff;
  status: Record<string, unknown>;
};

export type EvidenceTarget = {
  osn_id?: string;
  evidence_id?: string;
  kind?: string;
  status?: string;
  notes?: string;
  artifact?: {
    url?: string;
    media_type?: string;
    file_name?: string;
  } | null;
};

export type ListRunEvidenceResult = {
  osn_id?: string | null;
  osn_ids?: string[];
  run_id?: string | null;
  targets: EvidenceTarget[];
  detail?: string;
};

export type SudArtifact = {
  entry?: string;
  media_kind?: "software" | "document";
  url?: string;
  text?: string | null;
  error?: string;
};

export type ModalChatResult = {
  reply: string;
  envelope: OsngProposeResult | null;
  contract: string | null;
  proposal_warning?: unknown;
  run_id: string;
  status: ProposeStatusResult;
};

/** Usage attribution sent as X-GT3-Actor-* headers. Never carries the PAT. */
export type GtihActor = {
  github_user_id: number | null;
  github_login: string;
  repo_url: string;
  source?: string;
};

type ActorOpts = { actor?: GtihActor | null };

type LaborOpts = ActorOpts & {
  onLog?: (line: string) => void;
  onStatus?: (st: unknown) => void;
  onLaborEvent?: (ev: unknown) => void;
};

type GtihClient = {
  getBaseUrl?: () => string;
  osng: {
    proposeFromIntentUntilDone: (
      args: {
        intent: string;
        max_descendants?: number;
        medium?: string;
        sample_id?: string;
      },
      opts?: LaborOpts
    ) => Promise<OsngProposeResult>;
    proposeFromCodebaseUntilDone: (
      args: {
        zip?: Blob | File | ArrayBuffer | Uint8Array;
        zip_base64?: string;
        zip_filename?: string;
        medium?: string;
        owners?: string[];
      },
      opts?: LaborOpts
    ) => Promise<OsngProposeResult>;
  };
  hanuman: {
    realizeUntilDone: (
      args: {
        osng_envelope?: OsngPack;
        prior_run_id?: string;
      },
      opts?: LaborOpts
    ) => Promise<RealizeUntilDoneResult>;
    listRunEvidence: (
      envelope: { root_osn_id?: string; nodes?: unknown[] },
      runId: string,
      extraIds?: string[],
      opts?: ActorOpts
    ) => Promise<ListRunEvidenceResult>;
    subgraphIds: (handoff: RealizeHandoff) => string[];
    getBudPreviewUrl: (runId: string, relPath?: string) => string;
    getBudArtifactUrl: (runId: string, entry?: string) => string;
    fetchBudText: (
      runId: string,
      pluginId?: string,
      opts?: ActorOpts
    ) => Promise<SudArtifact>;
    modalChatUntilDone: (
      args: {
        contract: "edit_osng" | "lineage_readonly";
        question: string;
        osng_envelope: OsngPack;
        focus_sample?: unknown;
        focus_content?: string;
        evidence_summary?: unknown;
        thread?: Array<{ role: string; content: string }>;
        focus_osn_id?: string | null;
      },
      opts?: LaborOpts
    ) => Promise<ModalChatResult>;
  };
};

declare global {
  interface Window {
    gtih?: GtihClient;
    createGtihClient?: (config?: { baseUrl?: string }) => GtihClient;
  }
}

export class OsngProposeError extends Error {
  status: number;
  detail?: string;
  debug?: unknown;
  body?: unknown;

  constructor(
    message: string,
    opts: { status: number; detail?: string; debug?: unknown; body?: unknown }
  ) {
    super(message);
    this.name = "OsngProposeError";
    this.status = opts.status;
    this.detail = opts.detail;
    this.debug = opts.debug;
    this.body = opts.body;
  }
}

export function formatProposeError(err: unknown): string {
  if (err instanceof OsngProposeError) {
    const parts = [
      `OSNG propose failed: ${err.detail || err.message}`,
      `HTTP ${err.status}`,
    ];
    if (err.debug != null) {
      parts.push("Debug:");
      parts.push(
        typeof err.debug === "string"
          ? err.debug
          : JSON.stringify(err.debug, null, 2)
      );
    }
    return parts.join("\n");
  }
  if (err && typeof err === "object") {
    const e = err as {
      message?: string;
      status?: number;
      detail?: string;
      debug?: unknown;
      body?: unknown;
    };
    if (e.status != null || e.detail != null || e.debug != null) {
      return formatProposeError(
        new OsngProposeError(e.detail || e.message || "OSNG propose failed", {
          status: Number(e.status) || 502,
          detail: e.detail,
          debug: e.debug,
          body: e.body,
        })
      );
    }
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

export function formatRealizeError(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { message?: string; detail?: string; status?: number };
    const detail = e.detail || e.message || "Realize failed";
    const status = e.status != null ? `HTTP ${e.status}` : null;
    return ["Realize failed:", detail, status].filter(Boolean).join("\n");
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

function sdkReady(gtih: GtihClient | undefined): gtih is GtihClient {
  return !!(
    gtih?.osng?.proposeFromIntentUntilDone &&
    gtih?.hanuman?.realizeUntilDone
  );
}

let loadPromise: Promise<GtihClient> | null = null;

export function loadGtihSdk(sdkUrl = resolveGtihSdkUrl()): Promise<GtihClient> {
  if (typeof window !== "undefined" && sdkReady(window.gtih)) {
    return Promise.resolve(window.gtih);
  }
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<GtihClient>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-gtih-sdk="1"]'
    );
    if (existing && sdkReady(window.gtih)) {
      resolve(window.gtih);
      return;
    }

    const script = document.createElement("script");
    script.src = sdkUrl;
    script.async = true;
    script.dataset.gtihSdk = "1";
    script.onload = () => {
      if (sdkReady(window.gtih)) {
        resolve(window.gtih);
      } else {
        reject(new Error("gtih-sdk.js loaded but window.gtih is incomplete"));
      }
    };
    script.onerror = () => {
      reject(new Error(`Failed to load GTIH SDK from ${sdkUrl}`));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

export async function proposeFromIntentUntilDone(
  args: {
    intent: string;
    max_descendants?: number;
    medium?: string;
    sample_id?: string;
  },
  opts?: LaborOpts
): Promise<OsngProposeResult> {
  const gtih = await loadGtihSdk();
  return await gtih.osng.proposeFromIntentUntilDone(args, opts);
}

export async function proposeFromCodebaseUntilDone(
  args: {
    zip?: Blob | File | ArrayBuffer | Uint8Array;
    zip_base64?: string;
    zip_filename?: string;
    medium?: string;
    owners?: string[];
  },
  opts?: LaborOpts
): Promise<OsngProposeResult> {
  const gtih = await loadGtihSdk();
  if (!gtih.osng?.proposeFromCodebaseUntilDone) {
    throw new Error("gtih.osng.proposeFromCodebaseUntilDone is unavailable");
  }
  return await gtih.osng.proposeFromCodebaseUntilDone(args, opts);
}

export async function realizeUntilDone(
  args: { osng_envelope: OsngPack; prior_run_id?: string },
  opts?: LaborOpts
): Promise<RealizeUntilDoneResult> {
  const gtih = await loadGtihSdk();
  return await gtih.hanuman.realizeUntilDone(args, opts);
}

export async function listRunEvidence(
  envelope: { root_osn_id?: string; nodes?: unknown[] },
  runId: string,
  extraIds?: string[],
  opts?: ActorOpts
): Promise<ListRunEvidenceResult> {
  const gtih = await loadGtihSdk();
  return await gtih.hanuman.listRunEvidence(envelope, runId, extraIds, opts);
}

export async function subgraphIds(handoff: RealizeHandoff): Promise<string[]> {
  const gtih = await loadGtihSdk();
  return gtih.hanuman.subgraphIds(handoff);
}

export async function fetchBudText(
  runId: string,
  pluginId?: string,
  opts?: ActorOpts
): Promise<SudArtifact> {
  const gtih = await loadGtihSdk();
  return await gtih.hanuman.fetchBudText(runId, pluginId, opts);
}

export async function getBudPreviewUrl(
  runId: string,
  relPath = "index.html"
): Promise<string> {
  const gtih = await loadGtihSdk();
  return gtih.hanuman.getBudPreviewUrl(runId, relPath);
}

export async function modalChatUntilDone(
  args: {
    contract: "edit_osng" | "lineage_readonly";
    question: string;
    osng_envelope: OsngPack;
    focus_sample?: unknown;
    focus_content?: string;
    evidence_summary?: unknown;
    thread?: Array<{ role: string; content: string }>;
    focus_osn_id?: string | null;
  },
  opts?: LaborOpts
): Promise<ModalChatResult> {
  const gtih = await loadGtihSdk();
  return await gtih.hanuman.modalChatUntilDone(args, opts);
}

export function packFromEnvelope(
  envelope: {
    root_osn_id?: string;
    nodes?: Array<Record<string, unknown>>;
  } | null
): OsngPack | null {
  if (!envelope || !Array.isArray(envelope.nodes) || envelope.nodes.length === 0) {
    return null;
  }
  const root =
    String(envelope.root_osn_id || "").trim() ||
    String(envelope.nodes[0]?.id || "").trim();
  if (!root) return null;
  return {
    root_osn_id: root,
    nodes: envelope.nodes as OsngPack["nodes"],
  };
}
