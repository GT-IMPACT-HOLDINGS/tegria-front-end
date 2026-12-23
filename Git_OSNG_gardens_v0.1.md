# Tegria v0.1 — GitHub OSNG gardens

## Product rules

- **Gardens:** multi-tab gallery — **Samples** (read-only OSNG Store) + **N GitHub package repos**. The **`+`** tab opens Connect, then becomes a Volumes/OSNG board with **Sync** and **Disconnect**.
- **One GitHub repo → one garden tab** (multiple package tabs from one repo is v0.3).
- **Repo shape (v0.1):** one package at **repository root** (`manifest.json` + `*.osn.yaml`). Other files are ignored/preserved.
- **OSN schema on Tegria writes:** quiet commit / Sync prep / adopt emit **`schema_version: osn/0.4`**. Native links are **only** `graph.parent_osn_ids` (descendant→ancestor). Authored `graph.child_osn_ids` is **forbidden** (written as `[]`). On load, Tegria strips any legacy dual-write child lists and derives children for trees/volumes.
- **Auth:** paste a fine-scoped GitHub **PAT** (stored in browser `localStorage`). No device flow / OAuth App in v0.1.
- **Writes:** working branch created on **Connect**; **quiet commits** on editing-session end (field blur, intentional OSN/page change, Propose/Edit turn; Sync flushes first); in-between edits stay in browser memory; gallery **link edits** (native parent / standard ancestor attach or detach) commit immediately (see *Flows* step 4); **Sync must land** (see *Manifest as cache* below); then the working branch is deleted and a new one is created from the default tip.
- **Fresh branch reads:** branch tips are always read live from GitHub (no browser HTTP cache), so Sync's compare and fast-forward see commits made moments earlier.
- **Conflicts:** Tegria-assisted (ours / theirs → commit → Sync again). Only a path changed on **both** sides (typically the same `*.osn.yaml`) is a conflict; `manifest.json` never conflicts because it is recomputed.
- **Sync cancel / blocked:** **full abort** (close PR, delete working branch; keep in-memory pack).
- **Propose adopt:** write a draft pack into a connected garden at root; **block on OSN id/file collisions**. New volume via Sidebar **+** while the last gallery tab was a Git garden **auto-adopts** into that garden after propose (Samples/`+` tab keep unbound draft → manual Adopt).
- **Disconnect:** remove the garden tab; if that garden owned the open cockpit pack, **clear the pack**.
- **Invariant:** open pack source = the garden it was opened from.

## Manifest versions

| `manifest_version` | Meaning |
| --- | --- |
| missing / **1** | Legacy package descriptor (`id`, `title`, `root_osn_id`, …). **No** inventory integrity check. |
| **≥ 2** | Inventory: `osns[]` with `path` + optional `graph` mirror. Tegria **alarms** if YAML membership/relationships disagree. |

On any Tegria package commit (quiet commit / Sync prep / adopt), if the repo is still v1 or unversioned, Tegria **upgrades** `manifest.json` to **version 2** (paths + graph mirror) in that commit and dual-writes thereafter.

### Manifest as cache (Sync)

`manifest.json` is derived data: Sync never merges it, it **recomputes** it.

1. Flush quiet commits; read the default tip `T` and run the **same integrity check as garden load** on it. If `T`'s OSN YAML and manifest disagree (a change made outside Tegria), Sync raises an **integrity alarm and pauses**: nothing is rebuilt or landed until the external change is rolled back on GitHub.
2. Replay the working branch's changed paths (except `manifest.json`) as **one commit on top of `T`**. A path also changed on the default branch since the working branch's base is a conflict (ours/theirs); resolved paths are taken from the working branch on the next Sync. If the working branch has nothing new, Sync **pulls** instead: a working branch behind `T` is moved to `T` and the board and open pack reload ("Nothing new to land; pulled the latest …"); otherwise "Up to date with …".
3. Rebuild `manifest.json` (v2 inventory) from the full post-replay `*.osn.yaml` set; package metadata comes from `T`'s manifest.
4. Land as a **compare-and-swap**: fast-forward the default branch to the replay commit (GitHub refuses if it moved past `T`). If someone landed first, go back to step 1 (so the new tip is integrity-checked too). If the branch is protected, open the temporary Sync PR and squash-merge it instead (a PR that turns dirty also triggers a fresh replay).
5. Re-check the landed tip. A protected-branch PR merge can absorb a concurrent external change; if the result fails integrity, Sync reports the alarm and stays paused (the garden load alarm fires too) until that change is rolled back.

Git history is the manifest archive; no locks are used.

**TODO(v0.3):** close the disintegrity hole — v1 currently skips checks; v0.3 should require upgrade or check all versions.

## PAT permissions

Create a fine-grained PAT with access to the target repo(s):

- **Contents:** Read and write (branch, commit, read package files)
- **Pull requests:** Read and write (temporary Sync PR + squash merge)

Org tip: some orgs reject fine-grained PATs with lifetime **> 366 days**.

Paste the token on the gallery **`+`** Connect card. It is stored only in `localStorage` until cleared/disconnected.

## Flows

1. **Connect** — paste PAT + `owner/repo` → validate package root → create `tegria/osng-…` working branch → Git tab.
   - **Day zero (empty repo):** GitHub answers 404 "This repository is empty." → Connect offers **Initialize as OSNG garden** (title defaults to the repo name) → one Contents API commit of `manifest.json` (`manifest_version: 2`, `root_osn_id: ""`, `osns: []`) creates the default branch → normal Connect. The board shows "No volumes yet"; the first Sidebar **+** proposal auto-adopts (sets `root_osn_id`) and Sync lands it with a rebuilt inventory. An empty `root_osn_id` is only valid while the package has no `*.osn.yaml`.
2. **Open** — click a volume → cockpit pack with `packGardenId` bound to that garden.
3. **Edit** — outcome edits stay in memory while typing; quiet commit on field blur / intentional page change / finished Propose/Edit turn (default branch unchanged). First commit upgrades legacy manifests to v2.
4. **Link** — on a Git garden board, attach/detach a native parent or standard ancestor (same gestures as Samples) → the board shows the new arrow at once → the changed `*.osn.yaml` file(s) and a rebuilt `manifest.json` commit to the working branch immediately → board and open pack reload. Sync waits for any pending link commit. After every reload from Git, the YAML is authoritative (in-browser link edits are dropped), so a teammate's relationship change pulled by Sync is shown as landed.
5. **Sync** — flush → ensure v2 manifest → replay onto default tip + rebuild manifest → fast-forward default (PR squash-merge if protected; retry on races) → delete working branch → new working branch → reload. With nothing to land, Sync pulls the latest default tip (see *Manifest as cache* step 2).
6. **Conflict** — choose ours/theirs per file → Sync again; or **Abort Sync**.
7. **Adopt** — Sidebar **+** after a Git gallery tab auto-adopts into that garden on propose success. Unbound drafts (Samples/`+` context, or failed auto-adopt) still use **Adopt into garden** → write root package files if no collisions → pack becomes Git-bound (`ready`).
8. **Disconnect** — drop binding; clear cockpit pack if it belonged to that garden.

## Phased exit checklists (summary)

1. Gallery shell — Samples unchanged; `+` visible  
2. Connect — PAT + package board; Disconnect removes tab  
3. Open Git volume into cockpit; Samples unbound  
4. Quiet commits on working branch; default tip unchanged  
5. Sync squash-lands; conflicts/abort; disconnect clears pack; adopt collision block; docs  
6. Link edits commit to the working branch and land on Sync; a teammate's Sync pulls landed changes, including relationship changes  

## Future examination

- Sync failure/cancel currently **full-aborts** remote state (clean, higher retry cost). Later: keep working branch / PR for cheaper retries vs clutter.
- Replace paste-PAT with GitHub device flow / OAuth App.
