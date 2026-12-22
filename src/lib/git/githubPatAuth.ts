/**
 * Paste-PAT auth for Tegria Git gardens (v0.1).
 * Token is stored in localStorage and shared across connected gardens.
 */

const STORAGE_KEY = "tegria.git.githubPat";

export class GitHubAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubAuthError";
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
}

/** Validate PAT against GitHub; throws GitHubAuthError on failure. */
export async function validatePat(token: string): Promise<{ login: string }> {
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
  const body = (await res.json()) as { login?: string };
  const login = String(body.login || "").trim();
  if (!login) {
    throw new GitHubAuthError("GitHub did not return a user login for this token.");
  }
  return { login };
}

export async function ensureValidStoredPat(
  tokenOverride?: string
): Promise<string> {
  const token = (tokenOverride ?? getStoredPat() ?? "").trim();
  if (!token) {
    throw new GitHubAuthError("Personal access token is required.");
  }
  await validatePat(token);
  setStoredPat(token);
  return token;
}
