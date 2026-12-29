/**
 * Paste-PAT auth for Tegria Git gardens (v0.1).
 * Token is stored in localStorage and shared across connected gardens.
 * The GitHub account behind the token is the Tegria user (ownership v0.1).
 * Only the non-secret identity (id, login, name, avatar) is cached.
 */

const STORAGE_KEY = "tegria.git.githubPat";
const IDENTITY_KEY = "tegria.git.githubIdentity";

export type GitHubIdentity = {
  id: number;
  login: string;
  name: string;
  avatar_url: string;
};

export class GitHubAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubAuthError";
  }
}

const identityListeners = new Set<() => void>();

function notifyIdentityChange(): void {
  for (const fn of [...identityListeners]) {
    try {
      fn();
    } catch {
      /* ignore listener errors */
    }
  }
}

/** Subscribe to identity changes (connect, refresh, clear). Returns unsubscribe. */
export function onIdentityChange(listener: () => void): () => void {
  identityListeners.add(listener);
  return () => {
    identityListeners.delete(listener);
  };
}

function normalizeIdentity(raw: unknown): GitHubIdentity | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "number" ? o.id : Number(o.id);
  const login = String(o.login || "").trim();
  if (!Number.isFinite(id) || !login) return null;
  return {
    id,
    login,
    name: String(o.name || "").trim(),
    avatar_url: String(o.avatar_url || "").trim(),
  };
}

export function getStoredIdentity(): GitHubIdentity | null {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (!raw) return null;
    return normalizeIdentity(JSON.parse(raw));
  } catch {
    return null;
  }
}

function setStoredIdentity(identity: GitHubIdentity): void {
  try {
    const prev = getStoredIdentity();
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
    if (
      !prev ||
      prev.id !== identity.id ||
      prev.login !== identity.login ||
      prev.avatar_url !== identity.avatar_url
    ) {
      notifyIdentityChange();
    }
  } catch {
    /* ignore */
  }
}

export function clearStoredIdentity(): void {
  try {
    const had = localStorage.getItem(IDENTITY_KEY) != null;
    localStorage.removeItem(IDENTITY_KEY);
    if (had) notifyIdentityChange();
  } catch {
    /* ignore */
  }
}

export function getStoredPat(): string | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    const trimmed = (v || "").trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

export function setStoredPat(token: string): void {
  const trimmed = token.trim();
  if (!trimmed) {
    clearStoredPat();
    return;
  }
  localStorage.setItem(STORAGE_KEY, trimmed);
}

export function clearStoredPat(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  clearStoredIdentity();
}

/** Validate PAT against GitHub; throws GitHubAuthError on failure. */
export async function validatePat(token: string): Promise<GitHubIdentity> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new GitHubAuthError("Personal access token is required.");
  }
  let res: Response;
  try {
    res = await fetch("https://api.github.com/user", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${trimmed}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
  } catch (e) {
    throw new GitHubAuthError(
      e instanceof Error ? e.message : "Network error validating token"
    );
  }
  if (res.status === 401) {
    throw new GitHubAuthError("Invalid or expired personal access token.");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new GitHubAuthError(
      text || `GitHub rejected the token (HTTP ${res.status}).`
    );
  }
  const body = (await res.json()) as {
    id?: unknown;
    login?: unknown;
    name?: unknown;
    avatar_url?: unknown;
  };
  const identity = normalizeIdentity(body);
  if (!identity) {
    throw new GitHubAuthError("GitHub did not return a user login for this token.");
  }
  return identity;
}

export async function ensureValidStoredPat(
  tokenOverride?: string
): Promise<string> {
  const token = (tokenOverride ?? getStoredPat() ?? "").trim();
  if (!token) {
    throw new GitHubAuthError("Personal access token is required.");
  }
  const identity = await validatePat(token);
  setStoredPat(token);
  setStoredIdentity(identity);
  return token;
}

/**
 * Re-read the identity of the stored PAT (e.g. on app start).
 * Never throws: on failure the cached identity is kept and returned.
 * With no stored PAT the cached identity is cleared.
 */
export async function refreshIdentity(): Promise<GitHubIdentity | null> {
  const token = getStoredPat();
  if (!token) {
    clearStoredIdentity();
    return null;
  }
  try {
    const identity = await validatePat(token);
    setStoredIdentity(identity);
    return identity;
  } catch {
    return getStoredIdentity();
  }
}
