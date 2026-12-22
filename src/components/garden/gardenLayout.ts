/**
 * Top-view volume layout (ported from osng_thematic_lineage_planes_v6.html).
 */

import type {
  StoreGardenEdge,
  StoreGardenNode,
  StoreGardenVolume,
} from "../../lib/osngStoreClient";

const TOP_VOLUME_GAP = 48;
const TOP_MIN_VOLUME_RADIUS = 78;
const TOP_NODE_PAD = 28;
/** Match illustrator v6; was 52 in the port and crushed 2-node volumes after fit-scale. */
const TOP_RING_BASE = 92;
const TOP_RING_FAN_LOG = 0.38;
/** Minimum center-to-center distance between OSNs in a volume (local layout units). */
const TOP_MIN_NODE_SEP = 110;
/**
 * After garden fit-scale, keep at least this many board pixels between OSN centers
 * in the same volume so root/child labels do not stack.
 */
const TOP_MIN_NODE_BOARD_SEP = 100;

export type BoardPoint = { x: number; y: number };

export type LaidOutVolume = {
  volume_root_id: string;
  package_id: string;
  label: string;
  cx: number;
  cy: number;
  r: number;
  nodePositions: Record<string, BoardPoint>;
};

export type GardenLayout = {
  volumes: LaidOutVolume[];
  width: number;
  height: number;
};

function childrenMap(nodes: StoreGardenNode[]): Map<string, string[]> {
  // Prefer runtime-derived lists already filled by Store/session merge;
  // rebuild from parents if a node still carries empty authored children.
  const fromParents = new Map<string, string[]>();
  for (const n of nodes) {
    for (const p of n.graph?.parent_osn_ids || []) {
      const list = fromParents.get(p);
      if (list) list.push(n.id);
      else fromParents.set(p, [n.id]);
    }
  }
  for (const [, kids] of fromParents) {
    kids.sort((a, b) => a.localeCompare(b));
  }
  const m = new Map<string, string[]>();
  for (const n of nodes) {
    const derived = fromParents.get(n.id);
    m.set(
      n.id,
      derived && derived.length
        ? derived
        : [...(n.graph?.child_osn_ids || [])]
    );
  }
  return m;
}

function ringForFan(m: number): number {
  const base =
    TOP_RING_BASE * (1 + TOP_RING_FAN_LOG * Math.log(Math.max(1, m)));
  let R = Math.max(base, TOP_MIN_NODE_SEP);
  // Sibling chord on the ring must also clear the minimum separation.
  if (m >= 2) {
    const chordR = TOP_MIN_NODE_SEP / (2 * Math.sin(Math.PI / m));
    R = Math.max(R, chordR);
  }
  return R;
}

/** Push volume members apart in local space; volume root stays at the origin. */
function enforceMinNodeSeparation(
  rootId: string,
  positions: Record<string, BoardPoint>,
  minDist: number
) {
  const ids = Object.keys(positions);
  if (ids.length < 2) return;
  for (let iter = 0; iter < 10; iter += 1) {
    let moved = false;
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const idA = ids[i];
        const idB = ids[j];
        const a = positions[idA];
        const b = positions[idB];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d >= minDist) continue;
        if (d < 1e-6) {
          const angle = (2 * Math.PI * j) / ids.length;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          d = 1;
        }
        const ux = dx / d;
        const uy = dy / d;
        const gap = minDist - d;
        const aIsRoot = idA === rootId;
        const bIsRoot = idB === rootId;
        if (aIsRoot && !bIsRoot) {
          b.x += ux * gap;
          b.y += uy * gap;
        } else if (bIsRoot && !aIsRoot) {
          a.x -= ux * gap;
          a.y -= uy * gap;
        } else {
          const half = gap / 2;
          a.x -= ux * half;
          a.y -= uy * half;
          b.x += ux * half;
          b.y += uy * half;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  // Keep root pinned after separation nudges.
  positions[rootId] = { x: 0, y: 0 };
}

function minPairwiseDistance(positions: Record<string, BoardPoint>): number {
  const pts = Object.values(positions);
  if (pts.length < 2) return Infinity;
  let min = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    for (let j = i + 1; j < pts.length; j += 1) {
      min = Math.min(
        min,
        Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y)
      );
    }
  }
  return min;
}

function layoutVolumeRadial(
  rootId: string,
  memberIds: Set<string>,
  children: Map<string, string[]>
): Record<string, BoardPoint> {
  const positions: Record<string, BoardPoint> = {};
  positions[rootId] = { x: 0, y: 0 };

  const sizeMemo = new Map<string, number>();
  function subtreeSize(id: string): number {
    const cached = sizeMemo.get(id);
    if (cached != null) return cached;
    const kids = (children.get(id) || []).filter((c) => memberIds.has(c));
    let n = 1;
    kids.forEach((childId) => {
      n += subtreeSize(childId);
    });
    sizeMemo.set(id, n);
    return n;
  }

  function place(parentId: string, sectorStart: number, sectorEnd: number) {
    const kids = (children.get(parentId) || []).filter((c) => memberIds.has(c));
    if (!kids.length) return;
    const width = sectorEnd - sectorStart;
    const parentPos = positions[parentId] || { x: 0, y: 0 };
    const m = kids.length;
    const R = ringForFan(m);
    const sizes = kids.map(subtreeSize);
    const total = sizes.reduce((sum, value) => sum + value, 0) || m;
    let cursor = sectorStart;
    kids.forEach((childId, index) => {
      const childWidth = width * (sizes[index] / total);
      const angle = cursor + childWidth / 2;
      positions[childId] = {
        x: parentPos.x + R * Math.cos(angle),
        y: parentPos.y + R * Math.sin(angle),
      };
      place(childId, cursor, cursor + childWidth);
      cursor += childWidth;
    });
  }

  subtreeSize(rootId);
  place(rootId, 0, Math.PI * 2);
  enforceMinNodeSeparation(rootId, positions, TOP_MIN_NODE_SEP);
  return positions;
}

function placeVolumeCenters(radii: number[]): BoardPoint[] {
  const n = radii.length;
  const centers: BoardPoint[] = [];
  if (n === 0) return centers;
  if (n === 1) {
    centers.push({ x: 0, y: 0 });
    return centers;
  }
  if (n === 2) {
    const sep = radii[0] + radii[1] + TOP_VOLUME_GAP;
    centers.push({ x: -sep / 2, y: 0 });
    centers.push({ x: sep / 2, y: 0 });
    return centers;
  }
  let ring = 0;
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const chord = radii[i] + radii[j] + TOP_VOLUME_GAP;
    const needed = chord / (2 * Math.sin(Math.PI / n));
    ring = Math.max(ring, needed);
  }
  for (let i = 0; i < n; i += 1) {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    centers.push({ x: Math.cos(angle) * ring, y: Math.sin(angle) * ring });
  }
  return centers;
}

export function layoutGardenTop(
  volumes: StoreGardenVolume[],
  nodes: StoreGardenNode[],
  boardWidth: number,
  boardHeight: number
): GardenLayout {
  const inset = { top: 40, right: 28, bottom: 40, left: 28 };
  const gardenWidth = Math.max(120, boardWidth - inset.left - inset.right);
  const gardenHeight = Math.max(120, boardHeight - inset.top - inset.bottom);
  const children = childrenMap(nodes);

  const prepared = volumes.map((vol) => {
    const memberIds = new Set(vol.osn_ids);
    const local = layoutVolumeRadial(vol.volume_root_id, memberIds, children);
    let maxR = 0;
    Object.values(local).forEach((point) => {
      maxR = Math.max(maxR, Math.hypot(point.x, point.y));
    });
    return {
      vol,
      local,
      radius: Math.max(TOP_MIN_VOLUME_RADIUS, maxR + TOP_NODE_PAD),
    };
  });

  const centers = placeVolumeCenters(prepared.map((e) => e.radius));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  prepared.forEach((entry, index) => {
    const center = centers[index];
    minX = Math.min(minX, center.x - entry.radius);
    maxX = Math.max(maxX, center.x + entry.radius);
    minY = Math.min(minY, center.y - entry.radius);
    maxY = Math.max(maxY, center.y + entry.radius);
  });

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const pad = 28;
  const fitScale = Math.min(
    (gardenWidth - pad * 2) / spanX,
    (gardenHeight - pad * 2) / spanY
  );
  // Fit-scale alone can crush small volumes; floor scale so OSN labels stay apart.
  let minLocalSep = Infinity;
  for (const entry of prepared) {
    minLocalSep = Math.min(minLocalSep, minPairwiseDistance(entry.local));
  }
  const sepFloorScale =
    Number.isFinite(minLocalSep) && minLocalSep > 0
      ? TOP_MIN_NODE_BOARD_SEP / minLocalSep
      : 0;
  const scale = Math.max(fitScale, sepFloorScale);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const originX = inset.left + gardenWidth / 2;
  const originY = inset.top + gardenHeight / 2;

  function toBoard(x: number, y: number): BoardPoint {
    return {
      x: originX + (x - midX) * scale,
      y: originY + (y - midY) * scale,
    };
  }

  const laid: LaidOutVolume[] = prepared.map((entry, index) => {
    const center = centers[index];
    const boardCenter = toBoard(center.x, center.y);
    const boardRadius = entry.radius * scale;
    const nodePositions: Record<string, BoardPoint> = {};
    Object.entries(entry.local).forEach(([id, local]) => {
      nodePositions[id] = toBoard(center.x + local.x, center.y + local.y);
    });
    return {
      volume_root_id: entry.vol.volume_root_id,
      package_id: entry.vol.package_id,
      label: entry.vol.label,
      cx: boardCenter.x,
      cy: boardCenter.y,
      r: boardRadius,
      nodePositions,
    };
  });

  return { volumes: laid, width: boardWidth, height: boardHeight };
}

export function edgeEndpoints(
  edge: StoreGardenEdge,
  nodeIndex: Map<string, { volume: LaidOutVolume; point: BoardPoint }>
): { x1: number; y1: number; x2: number; y2: number } | null {
  const a = nodeIndex.get(edge.from);
  const b = nodeIndex.get(edge.to);
  if (!a || !b) return null;
  return { x1: a.point.x, y1: a.point.y, x2: b.point.x, y2: b.point.y };
}

export function buildNodeIndex(
  laid: LaidOutVolume[]
): Map<string, { volume: LaidOutVolume; point: BoardPoint }> {
  const m = new Map<string, { volume: LaidOutVolume; point: BoardPoint }>();
  for (const vol of laid) {
    for (const [id, point] of Object.entries(vol.nodePositions)) {
      m.set(id, { volume: vol, point });
    }
  }
  return m;
}

/** Shift a laid volume (halo center + member stars) by board-space delta. */
export function translateLaidVolume(
  vol: LaidOutVolume,
  dx: number,
  dy: number
): LaidOutVolume {
  if (!dx && !dy) return vol;
  const nodePositions: Record<string, BoardPoint> = {};
  for (const [id, p] of Object.entries(vol.nodePositions)) {
    nodePositions[id] = { x: p.x + dx, y: p.y + dy };
  }
  return {
    ...vol,
    cx: vol.cx + dx,
    cy: vol.cy + dy,
    nodePositions,
  };
}

/** Apply per-volume board-space offsets on top of an auto layout. */
export function applyVolumeOffsets(
  laid: LaidOutVolume[],
  offsets: Record<string, BoardPoint> | null | undefined
): LaidOutVolume[] {
  if (!offsets) return laid;
  return laid.map((vol) => {
    const o = offsets[vol.volume_root_id];
    if (!o || (!o.x && !o.y)) return vol;
    return translateLaidVolume(vol, o.x, o.y);
  });
}
