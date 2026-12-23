/**
 * Generic garden source surface for the multi-garden gallery.
 * Samples use the OSNG Store; Git package repos use createGitHubPackageGardenSource.
 */

import {
  getGarden,
  getVolume,
  type StoreGarden,
  type StoreVolumeEnvelope,
} from "./osngStoreClient";

export type GardenSourceKind = "samples" | "git";

export type GardenSourceId = string;

export const SAMPLES_GARDEN_ID: GardenSourceId = "samples";

/** Sentinel tab id for the latent “Add garden” (+) control — not a real source. */
export const ADD_GARDEN_TAB_ID = "add";

export type GalleryTabId = GardenSourceId | typeof ADD_GARDEN_TAB_ID;

export interface GardenSource {
  id: GardenSourceId;
  kind: GardenSourceKind;
  label: string;
  loadGarden(): Promise<StoreGarden>;
  loadVolume(volumeRootId: string): Promise<StoreVolumeEnvelope>;
}

export function createSamplesGardenSource(): GardenSource {
  return {
    id: SAMPLES_GARDEN_ID,
    kind: "samples",
    label: "Samples",
    loadGarden: () => getGarden(),
    loadVolume: (volumeRootId: string) => getVolume(volumeRootId),
  };
}
