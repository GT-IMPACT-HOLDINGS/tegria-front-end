/**
 * Adopt an in-memory propose draft into a connected Git garden (package root).
 * Blocks when any OSN id / filename already exists in the package.
 */

import type { OsngPack } from "../packSession";
import {
  getGardenBinding,
  upsertGardenBinding,
} from "./gardenBindings";
import {
  commitPackageFiles,
  ensureWorkingBranch,
  loadPackageRepo,
} from "./githubPackageRepo";
import { getStoredPat } from "./githubPatAuth";
import {
  findAdoptCollisions,
  packageFilesForAdopt,
} from "./osngPackageCodec";
import { rememberPackageSnapshot } from "./quietCommitScheduler";

export async function adoptPackIntoGarden(args: {
  gardenId: string;
  pack: OsngPack;
  title?: string;
}): Promise<{ packageId: string; workingBranch: string }> {
  const token = getStoredPat();
  if (!token) throw new Error("No GitHub PAT stored.");
  let binding = getGardenBinding(args.gardenId);
  if (!binding) throw new Error("Garden is not connected.");

  const workingBranch = await ensureWorkingBranch({
    token,
    owner: binding.owner,
    repo: binding.repo,
    defaultBranch: binding.defaultBranch || "main",
    preferred: binding.workingBranch,
  });
  if (!workingBranch) {
    throw new Error(
      "Cannot adopt: GitHub token cannot create a working branch (403 on createRef)."
    );
  }
  binding = upsertGardenBinding({ ...binding, workingBranch });

  const loaded = await loadPackageRepo(
    token,
    binding.owner,
    binding.repo,
    workingBranch
  );
  const collisions = findAdoptCollisions({
    pack: args.pack,
    byId: loaded.byId,
    fileNameById: loaded.fileNameById,
  });
  if (collisions.length) {
    throw new Error(
      `Adopt blocked — colliding OSN id/file:\n- ${collisions.join("\n- ")}`
    );
  }

  const packageId =
    loaded.manifest.id ||
    `${binding.owner}-${binding.repo}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  const title =
    args.title?.trim() ||
    loaded.manifest.title ||
    `${binding.owner}/${binding.repo}`;

  const { updates, manifest } = packageFilesForAdopt({
    pack: args.pack,
    packageId,
    title,
    baseManifest: loaded.manifest,
    existingById: loaded.byId,
    existingFileNameById: loaded.fileNameById,
  });
  await commitPackageFiles({
    token,
    owner: binding.owner,
    repo: binding.repo,
    branch: workingBranch,
    message: `tegria: adopt proposed pack into ${packageId}`,
    updates,
  });
  const after = await loadPackageRepo(
    token,
    binding.owner,
    binding.repo,
    workingBranch
  );
  rememberPackageSnapshot(args.gardenId, {
    ...after,
    manifest,
  });

  return { packageId, workingBranch };
}
