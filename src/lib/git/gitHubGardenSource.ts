/**
 * GardenSource backed by a connected GitHub one-package repo.
 * Phase 4: reads working-branch tip when present; else default branch.
 */

import type { GardenSource } from "../gardenSource";
import type { StoreGarden, StoreVolumeEnvelope } from "../osngStoreClient";
import {
  getGardenBinding,
  upsertGardenBinding,
  type GitGardenBinding,
} from "./gardenBindings";
import {
  loadPackageRepo,
  resolvePackageReadRef,
  volumeFromLoaded,
  type LoadedPackageRepo,
} from "./githubPackageRepo";
import { getStoredPat, GitHubAuthError } from "./githubPatAuth";
import { rememberPackageSnapshot } from "./quietCommitScheduler";

export type GitHubPackageGardenSource = GardenSource & {
  kind: "git";
  binding: GitGardenBinding;
  /** Last successful load (for volume open / quiet commits). */
  getCachedLoad(): LoadedPackageRepo | null;
};

export function createGitHubPackageGardenSource(
  binding: GitGardenBinding
): GitHubPackageGardenSource {
  let cached: LoadedPackageRepo | null = null;
  let liveBinding = binding;

  const source: GitHubPackageGardenSource = {
    id: binding.id,
    kind: "git",
    label: binding.label,
    get binding() {
      return liveBinding;
    },
    getCachedLoad: () => cached,
    async loadGarden(): Promise<StoreGarden> {
      const token = getStoredPat();
      if (!token) {
        throw new GitHubAuthError(
          "No GitHub token stored. Paste a personal access token on the Add garden tab."
        );
      }

      // Prefer persisted binding (may have a fresher workingBranch).
      liveBinding = getGardenBinding(binding.id) || liveBinding;

      // Read-only: never create a working branch on gallery open (createRef needs
      // Contents write and was failing Connect/view with 403 on org repos).
      const readRef = await resolvePackageReadRef({
        token,
        owner: liveBinding.owner,
        repo: liveBinding.repo,
        defaultBranch: liveBinding.defaultBranch || "main",
        preferred: liveBinding.workingBranch,
      });

      const loaded = await loadPackageRepo(
        token,
        liveBinding.owner,
        liveBinding.repo,
        readRef
      );
      cached = loaded;
      rememberPackageSnapshot(liveBinding.id, loaded);
      if (loaded.defaultBranch) {
        liveBinding = upsertGardenBinding({
          ...liveBinding,
          defaultBranch: loaded.defaultBranch,
        });
      }
      return loaded.garden;
    },
    async loadVolume(volumeRootId: string): Promise<StoreVolumeEnvelope> {
      if (!cached) {
        await source.loadGarden();
      }
      if (!cached) {
        throw new Error("Failed to load package repo for volume.");
      }
      return volumeFromLoaded(cached, volumeRootId);
    },
  };

  return source;
}
