/**
 * Usage attribution for GT3: who (GitHub identity from the PAT) and which repository.
 * Only the non-secret identity and the repo URL leave the browser; the PAT never does.
 */

import { getGardenBinding } from "./git/gardenBindings";
import type { GitHubIdentity } from "./git/githubPatAuth";
import type { GtihActor } from "./gtihClient";

export function repoUrlForGarden(gardenId: string | null | undefined): string {
  if (!gardenId || !gardenId.startsWith("git:")) return "";
  const binding = getGardenBinding(gardenId);
  if (!binding) return "";
  return `https://github.com/${binding.owner}/${binding.repo}`;
}

/** Logs what is known: no identity → anonymous user; no Git garden → empty repo. */
export function actorFor(
  me: GitHubIdentity | null | undefined,
  gardenId: string | null | undefined
): GtihActor {
  return {
    github_user_id: me && Number.isFinite(me.id) ? me.id : null,
    github_login: me?.login || "anonymous",
    repo_url: repoUrlForGarden(gardenId),
    source: "tegria",
  };
}
