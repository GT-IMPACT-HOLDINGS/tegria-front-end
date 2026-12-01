/**
 * Deploy target + GTIH SDK URL, supplied by the environment (shell, `.env*`,
 * or Docker `-e` / `--build-arg`), never hard-coded per deployment:
 *
 *   DEPLOY_TARGET  `dev` (default) | `prod` — picks a hard-wired GTIH origin.
 *   GTIH_SDK_URL   Absolute URL of gtih-sdk.js; overrides DEPLOY_TARGET.
 *   OSNG_STORE_BASE_URL  Absolute base of the portable OSNG Store
 *     (default: `{GTIH origin}/tegria/v1/osng-store`).
 *
 * Values are read by Vite when the dev server starts or when `vite build` runs.
 */
export type DeployTarget = "dev" | "prod";

export const HARDWIRED_ORIGINS = {
  gtihDev: "http://localhost:8080",
  gtihProd: "https://gtih-image-latest.onrender.com",
  tegriaDev: "http://localhost:5173",
  tegriaProd: "https://tgfe-image-latest.onrender.com",
} as const;

const GTIH_SDK_PATH = "/gt2/gtih/gtih-sdk.js";

function readDeployTarget(): DeployTarget {
  const raw = String(import.meta.env.DEPLOY_TARGET ?? "").trim().toLowerCase();
  if (raw === "prod" || raw === "dev") return raw;
  if (raw) {
    console.warn(`[tegria] Unknown DEPLOY_TARGET="${raw}", falling back to "dev".`);
  }
  return "dev";
}

export const DEPLOY_TARGET: DeployTarget = readDeployTarget();

const GTIH_SDK_URL_OVERRIDE = String(import.meta.env.GTIH_SDK_URL ?? "").trim();

export function isProdDeploy(): boolean {
  return DEPLOY_TARGET === "prod";
}

export function resolveGtihOrigin(): string {
  if (GTIH_SDK_URL_OVERRIDE) {
    return new URL(GTIH_SDK_URL_OVERRIDE, window.location.href).origin;
  }
  return isProdDeploy()
    ? HARDWIRED_ORIGINS.gtihProd
    : HARDWIRED_ORIGINS.gtihDev;
}

/** Sole pre-execution GTIH fact for Tegria: absolute SDK URL. */
export function resolveGtihSdkUrl(): string {
  return GTIH_SDK_URL_OVERRIDE || `${resolveGtihOrigin()}${GTIH_SDK_PATH}`;
}

const OSNG_STORE_PATH = "/tegria/v1/osng-store";
const OSNG_STORE_BASE_URL_OVERRIDE = String(
  import.meta.env.OSNG_STORE_BASE_URL ?? ""
).trim();

/** Portable OSNG Store base (no trailing slash). */
export function resolveOsngStoreBaseUrl(): string {
  if (OSNG_STORE_BASE_URL_OVERRIDE) {
    return OSNG_STORE_BASE_URL_OVERRIDE.replace(/\/+$/, "");
  }
  return `${resolveGtihOrigin()}${OSNG_STORE_PATH}`;
}

/** Turn a GTIH root-relative path into an absolute URL on the GTIH origin. */
export function resolveGtihAbsoluteUrl(
  pathOrUrl: string | null | undefined
): string | null {
  const raw = String(pathOrUrl || "").trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
  const origin = resolveGtihOrigin().replace(/\/+$/, "");
  return raw.startsWith("/") ? `${origin}${raw}` : `${origin}/${raw}`;
}
