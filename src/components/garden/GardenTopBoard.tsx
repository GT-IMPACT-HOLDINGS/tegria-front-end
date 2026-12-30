import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  StoreGarden,
  StoreGardenNode,
  StoreGardenVolume,
} from "../../lib/osngStoreClient";
import { resolveConeOfOsn } from "../../lib/osngCones";
import { colorForOwner, rgbCss } from "../../lib/ownerHighlight";
import { isSessionDraftPackageId } from "../../lib/sessionGardenDrafts";
import {
  attachNativeParent,
  attachStandardAncestor,
  detachNativeParent,
  detachStandardAncestor,
  nativeParentOf,
  setGardenLinkPickActive,
  standardAncestorsOf,
} from "../../lib/sessionGraphEdits";
import {
  applyVolumeOffsets,
  buildNodeIndex,
  edgeEndpoints,
  layoutGardenTop,
  type BoardPoint,
  type LaidOutVolume,
} from "./gardenLayout";
import {
  GardenOsnContextMenu,
  type GardenContextAction,
} from "./GardenOsnContextMenu";

type LinkMode =
  | { kind: "attach_native"; fromId: string }
  | { kind: "attach_standard"; fromId: string }
  | { kind: "detach_standard"; fromId: string };

export type GardenOpenSelection = {
  /** Gallery tab / GardenSource id this open came from (Samples or git:…). */
  gardenId: string;
  volumeRootId: string;
  focusOsnId: string;
};

interface GardenTopBoardProps {
  garden: StoreGarden;
  /** Active gallery source id — stamped onto every open selection. */
  gardenId: string;
  onOpen: (selection: GardenOpenSelection) => void | Promise<void>;
  /**
   * Cockpit-focused OSN — volume halos that participate in that OSN's home
   * volume-root cited-spec cone; haircross stays on this OSN.
   */
  focusOsnId?: string;
  /** True while Realize is in flight (pulsing locked realize cone). */
  realizing?: boolean;
  /** Volume root frozen at Realize start — pulses for the whole job. */
  realizeVolumeRootId?: string | null;
  /** Owners whose OSN titles should use stable highlight colors. */
  selectedOwners?: Set<string>;
  /** Fired after a link attach/detach succeeds in the board. */
  onGraphEdited?: () => void;
  /**
   * Ownership gate for link edits (Git tabs only, i.e. when `onGraphEdited`
   * is set). Checked on the descendant OSN, whose YAML stores the link.
   */
  canEditOsn?: (osnId: string) => boolean;
  /** Steady review halo after a team build is ready. */
  reviewHoldVolumeRootId?: string | null;
  /** Acquire an edit lease before a Git link edit. False cancels the edit. */
  onBeginEdit?: () => Promise<boolean>;
}

/** Volume roots that contain ≥1 OSN in the cited-spec cone of `seedRootId`. */
function volumeRootsInCone(
  seedRootId: string,
  volumes: StoreGardenVolume[],
  nodeById: Map<string, StoreGardenNode>
): Set<string> {
  const roots = new Set<string>();
  if (!seedRootId) return roots;
  const cone = resolveConeOfOsn(seedRootId, nodeById);
  const coneIds = new Set(cone.map((n) => n.id));
  for (const vol of volumes) {
    if (
      vol.volume_root_id === seedRootId ||
      vol.osn_ids.some((id) => coneIds.has(id))
    ) {
      roots.add(vol.volume_root_id);
    }
  }
  roots.add(seedRootId);
  return roots;
}

/** 0 = idle, (0,1] = breath envelope (1 = full held inhale). */
function volumeBreathT(
  volumeRootId: string,
  pulseRoots: Set<string>,
  holdRoots: Set<string>,
  pulseT: number
): number {
  if (pulseRoots.has(volumeRootId)) return pulseT;
  if (holdRoots.has(volumeRootId)) return 1;
  return 0;
}

const EMPTY_OWNER_SET = new Set<string>();

const HALO_PEAK_NORMAL = 0.22;
/** Peak opacity for cone-breathing halos (+50% vs prior 2× normal). */
const HALO_PEAK_FOCUSED = HALO_PEAK_NORMAL * 2 * 1.5;
/** Cone volume halos breathe 0→1→0 once every this many seconds. */
export const FOCUS_BREATH_PERIOD_S = 6;
const ZOOM_MIN = 0.35;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.12;

/** Survives modal unmount so reopening keeps the user's place in the garden. */
const persistedGardenView = {
  pan: { x: 0, y: 0 },
  scale: 1,
  /** Board-space offsets from auto layout, keyed by volume_root_id. */
  volumeOffsets: {} as Record<string, BoardPoint>,
};

const VOLUME_DRAG_THRESHOLD_PX = 4;

/** Halo radius that fully encloses every member star (plus soft pad). */
function volumeHaloRadius(vol: LaidOutVolume): number {
  let maxD = 0;
  for (const p of Object.values(vol.nodePositions)) {
    maxD = Math.max(maxD, Math.hypot(p.x - vol.cx, p.y - vol.cy));
  }
  // Single-OSN volumes still need a visible halo around the lone star.
  return Math.max(maxD + 28, 36);
}

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** Display label matching garden title rendering (truncate + ellipsis). */
function gardenDisplayTitle(name: string): string {
  return name.length > 22 ? `${name.slice(0, 20)}…` : name;
}

/** Approximate half-extents of a centered SVG title (matches haircross math). */
function titleHalfExtents(
  label: string,
  fontSize: number,
  pad = 3
): { halfW: number; halfH: number } {
  return {
    halfW: (label.length * fontSize * 0.56) / 2 + 4 + pad,
    halfH: fontSize * 0.75 + 4 + pad,
  };
}

/**
 * Ray vs axis-aligned box centered at (cx,cy). Times are along S→E
 * (t=0 at S, t=1 at E). Returns null if the infinite line misses the box.
 */
function aabbHitTimes(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number
): { tEnter: number; tExit: number } | null {
  const dx = ex - sx;
  const dy = ey - sy;
  let tEnter = -Infinity;
  let tExit = Infinity;

  if (Math.abs(dx) < 1e-9) {
    if (sx < cx - halfW || sx > cx + halfW) return null;
  } else {
    let t1 = (cx - halfW - sx) / dx;
    let t2 = (cx + halfW - sx) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tEnter = Math.max(tEnter, t1);
    tExit = Math.min(tExit, t2);
  }

  if (Math.abs(dy) < 1e-9) {
    if (sy < cy - halfH || sy > cy + halfH) return null;
  } else {
    let t1 = (cy - halfH - sy) / dy;
    let t2 = (cy + halfH - sy) / dy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tEnter = Math.max(tEnter, t1);
    tExit = Math.min(tExit, t2);
  }

  if (tEnter > tExit) return null;
  return { tEnter, tExit };
}

/**
 * Clip S→E so the shaft leaves the start title box and stops at the end title box.
 * S/E are expected near each box center (OSN anchors).
 */
function clipSegmentToTitleBoxes(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  start: { cx: number; cy: number; halfW: number; halfH: number },
  end: { cx: number; cy: number; halfW: number; halfH: number }
): { x1: number; y1: number; x2: number; y2: number } | null {
  const a = aabbHitTimes(
    sx,
    sy,
    ex,
    ey,
    start.cx,
    start.cy,
    start.halfW,
    start.halfH
  );
  const b = aabbHitTimes(sx, sy, ex, ey, end.cx, end.cy, end.halfW, end.halfH);
  if (!a || !b) return null;
  const t0 = a.tExit;
  const t1 = b.tEnter;
  if (!(t0 < t1) || t1 - t0 < 0.02) return null;
  const dx = ex - sx;
  const dy = ey - sy;
  return {
    x1: sx + dx * t0,
    y1: sy + dy * t0,
    x2: sx + dx * t1,
    y2: sy + dy * t1,
  };
}

function circleHitsOnSegment(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  cx: number,
  cy: number,
  r: number
): number[] {
  const dx = ex - sx;
  const dy = ey - sy;
  const fx = sx - cx;
  const fy = sy - cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-9) return [];
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return [];
  const sqrt = Math.sqrt(disc);
  return [(-b - sqrt) / (2 * a), (-b + sqrt) / (2 * a)];
}

/**
 * First intersection of segment S→E with circle, traveling from S (entry from outside).
 * Used so arrows stop at the cited volume's halo rim.
 */
function segmentHitsCircleFromStart(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  cx: number,
  cy: number,
  r: number
): { x: number; y: number } | null {
  const ts = circleHitsOnSegment(sx, sy, ex, ey, cx, cy, r)
    .filter((t) => t >= 0 && t <= 1)
    .sort((u, v) => u - v);
  if (!ts.length) return null;
  const t = ts[0];
  const dx = ex - sx;
  const dy = ey - sy;
  return { x: sx + t * dx, y: sy + t * dy };
}

/**
 * Exit of segment S→E from a circle that contains S (descendant halo rim).
 * Used so arrows begin outside the descendant volume's halo.
 */
function segmentExitsCircleFromStart(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  cx: number,
  cy: number,
  r: number
): { x: number; y: number } | null {
  const ts = circleHitsOnSegment(sx, sy, ex, ey, cx, cy, r)
    .filter((t) => t > 1e-6 && t <= 1)
    .sort((u, v) => u - v);
  if (!ts.length) return null;
  const t = ts[0];
  const dx = ex - sx;
  const dy = ey - sy;
  return { x: sx + t * dx, y: sy + t * dy };
}

export function GardenTopBoard({
  garden,
  gardenId,
  onOpen,
  focusOsnId = "",
  realizing = false,
  realizeVolumeRootId = null,
  selectedOwners,
  onGraphEdited,
  canEditOsn,
  reviewHoldVolumeRootId = null,
  onBeginEdit,
}: GardenTopBoardProps) {
  const highlightOwners = selectedOwners ?? EMPTY_OWNER_SET;
  /** Ownership applies to Git link edits only; Samples edits stay session-only. */
  const linkEditAllowed = useCallback(
    (osnId: string) =>
      !onGraphEdited || !canEditOsn ? true : canEditOsn(osnId),
    [canEditOsn, onGraphEdited]
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 560 });
  /** 0→1→0 envelope — haircross + pulsing realize cone. */
  const [focusBreath, setFocusBreath] = useState(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    osnId: string;
  } | null>(null);
  const [linkMode, setLinkMode] = useState<LinkMode | null>(null);
  const [cursorBoard, setCursorBoard] = useState<BoardPoint | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  /** Retained pan/zoom (not reset on focus or reopen). */
  const [pan, setPan] = useState(() => ({ ...persistedGardenView.pan }));
  const [scale, setScale] = useState(() => persistedGardenView.scale);
  const [volumeOffsets, setVolumeOffsets] = useState<Record<string, BoardPoint>>(
    () => ({ ...persistedGardenView.volumeOffsets })
  );
  const [panning, setPanning] = useState(false);
  const [draggingVolumeId, setDraggingVolumeId] = useState<string | null>(null);
  const scaleRef = useRef(scale);
  const panRef = useRef(pan);
  const volumeOffsetsRef = useRef(volumeOffsets);
  const svgRef = useRef<SVGSVGElement>(null);
  scaleRef.current = scale;
  panRef.current = pan;
  volumeOffsetsRef.current = volumeOffsets;

  useEffect(() => {
    persistedGardenView.pan = { ...pan };
    persistedGardenView.scale = scale;
  }, [pan, scale]);
  useEffect(() => {
    persistedGardenView.volumeOffsets = { ...volumeOffsets };
  }, [volumeOffsets]);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
    moved: boolean;
  } | null>(null);
  const volumeDragRef = useRef<{
    pointerId: number;
    volumeRootId: string;
    startX: number;
    startY: number;
    originDx: number;
    originDy: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setSize({
        width: Math.max(320, rect.width),
        height: Math.max(280, rect.height),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    // Animate while focus cue or realize pulse needs the envelope.
    if (
      !focusOsnId &&
      !(realizing && realizeVolumeRootId) &&
      !reviewHoldVolumeRootId
    ) {
      setFocusBreath(0);
      return;
    }
    let raf = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const t = (now - started) / 1000;
      // One full breath (inhale + exhale) every FOCUS_BREATH_PERIOD_S.
      setFocusBreath(
        0.5 + 0.5 * Math.sin((2 * Math.PI * t) / FOCUS_BREATH_PERIOD_S)
      );
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [focusOsnId, realizing, realizeVolumeRootId, reviewHoldVolumeRootId]);

  const baseLayout = useMemo(
    () =>
      layoutGardenTop(garden.volumes, garden.nodes, size.width, size.height),
    [garden.volumes, garden.nodes, size.width, size.height]
  );

  const layout = useMemo(
    () => ({
      ...baseLayout,
      volumes: applyVolumeOffsets(baseLayout.volumes, volumeOffsets),
    }),
    [baseLayout, volumeOffsets]
  );

  const nodeById = useMemo(() => {
    const m = new Map<string, StoreGardenNode>();
    garden.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [garden.nodes]);

  const nodeIndex = useMemo(
    () => buildNodeIndex(layout.volumes),
    [layout.volumes]
  );

  /** Locked realize constellation — pulses while realizing. */
  const pulseVolumeRoots = useMemo(() => {
    if (!realizing || !realizeVolumeRootId) return new Set<string>();
    return volumeRootsInCone(realizeVolumeRootId, garden.volumes, nodeById);
  }, [realizing, realizeVolumeRootId, garden.volumes, nodeById]);

  /** Focus constellation — held full inhale (realize overlap pulses instead). */
  const holdVolumeRoots = useMemo(() => {
    const empty = new Set<string>();
    if (!focusOsnId) return empty;
    const homeRoot = nodeIndex.get(focusOsnId)?.volume.volume_root_id;
    if (!homeRoot) return empty;
    const focusRoots = volumeRootsInCone(homeRoot, garden.volumes, nodeById);
    // Same as realize cone → only pulse (no separate held set).
    if (
      pulseVolumeRoots.size > 0 &&
      focusRoots.size === pulseVolumeRoots.size &&
      [...focusRoots].every((id) => pulseVolumeRoots.has(id))
    ) {
      return empty;
    }
    return focusRoots;
  }, [focusOsnId, garden.volumes, nodeById, nodeIndex, pulseVolumeRoots]);

  const reviewHoldRoots = useMemo(() => {
    if (!reviewHoldVolumeRootId) return new Set<string>();
    return volumeRootsInCone(
      reviewHoldVolumeRootId,
      garden.volumes,
      nodeById
    );
  }, [reviewHoldVolumeRootId, garden.volumes, nodeById]);

  /** screen = pan + scale * layout (no forced focus centering). */
  const viewTransform = useMemo(
    () => `translate(${pan.x} ${pan.y}) scale(${scale})`,
    [pan.x, pan.y, scale]
  );

  function volumeRootForOsn(osnId: string): string | null {
    const hit = nodeIndex.get(osnId);
    return hit ? hit.volume.volume_root_id : null;
  }

  /** Title box for native-edge clipping (root uses volume-center label). */
  function osnTitleBox(
    osnId: string,
    hit: { volume: LaidOutVolume; point: BoardPoint }
  ): { cx: number; cy: number; halfW: number; halfH: number } {
    const isRoot = osnId === hit.volume.volume_root_id;
    const node = nodeById.get(osnId);
    const raw =
      node?.title ||
      (isRoot ? hit.volume.label : "") ||
      osnId;
    const fontSize = isRoot ? 12 : 10;
    const { halfW, halfH } = titleHalfExtents(
      gardenDisplayTitle(raw),
      fontSize
    );
    if (isRoot) {
      return { cx: hit.volume.cx, cy: hit.volume.cy, halfW, halfH };
    }
    return { cx: hit.point.x, cy: hit.point.y, halfW, halfH };
  }

  const clearLinkMode = useCallback(() => {
    setLinkMode(null);
    setCursorBoard(null);
    setGardenLinkPickActive(false);
  }, []);

  const clientToBoard = useCallback(
    (clientX: number, clientY: number): BoardPoint | null => {
      const svg = svgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      const s = scaleRef.current || 1;
      const p = panRef.current;
      return {
        x: (clientX - rect.left - p.x) / s,
        y: (clientY - rect.top - p.y) / s,
      };
    },
    []
  );

  const beginVolumeDrag = useCallback(
    (e: React.PointerEvent, volumeRootId: string) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const prior = volumeOffsetsRef.current[volumeRootId] || { x: 0, y: 0 };
      volumeDragRef.current = {
        pointerId: e.pointerId,
        volumeRootId,
        startX: e.clientX,
        startY: e.clientY,
        originDx: prior.x,
        originDy: prior.y,
        moved: false,
      };
      dragRef.current = null;
    },
    []
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return;
      if (volumeDragRef.current) return;
      // Do NOT setPointerCapture here — capture retargets click to the SVG and
      // swallows child onClick (halos / OSN hit targets). Capture only after pan.
      dragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originPanX: pan.x,
        originPanY: pan.y,
        moved: false,
      };
    },
    [pan.x, pan.y]
  );

  const onPointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if (linkMode) {
      const board = clientToBoard(e.clientX, e.clientY);
      if (board) setCursorBoard(board);
    }
    const vdrag = volumeDragRef.current;
    if (vdrag && e.pointerId === vdrag.pointerId) {
      const dx = e.clientX - vdrag.startX;
      const dy = e.clientY - vdrag.startY;
      if (!vdrag.moved && Math.hypot(dx, dy) > VOLUME_DRAG_THRESHOLD_PX) {
        vdrag.moved = true;
        suppressClickRef.current = true;
        setDraggingVolumeId(vdrag.volumeRootId);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
      if (vdrag.moved) {
        const s = scaleRef.current || 1;
        setVolumeOffsets((prev) => ({
          ...prev,
          [vdrag.volumeRootId]: {
            x: vdrag.originDx + dx / s,
            y: vdrag.originDy + dy / s,
          },
        }));
      }
      return;
    }

    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > VOLUME_DRAG_THRESHOLD_PX) {
      drag.moved = true;
      suppressClickRef.current = true;
      setPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (drag.moved) {
      setPan({
        x: drag.originPanX + dx,
        y: drag.originPanY + dy,
      });
    }
  }, [clientToBoard, linkMode]);

  const endPan = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const vdrag = volumeDragRef.current;
    if (vdrag && e.pointerId === vdrag.pointerId) {
      const didMove = vdrag.moved;
      volumeDragRef.current = null;
      setDraggingVolumeId(null);
      if (didMove) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          /* already released */
        }
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
      return;
    }

    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const didPan = drag.moved;
    dragRef.current = null;
    setPanning(false);
    if (didPan) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      // Clear suppress after the click from this gesture is discarded.
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  }, []);

  const completeLinkPick = useCallback(
    (targetId: string) => {
      if (!linkMode) return false;
      if (!linkEditAllowed(linkMode.fromId)) {
        setLinkError("This OSN is owned by someone else. Links are read-only.");
        return true;
      }
      if (onBeginEdit) {
        void onBeginEdit().then((allowed) => {
          if (!allowed) {
            setLinkError(
              "No editions are allowed during team attestation phase. Review evidences to enable progress."
            );
            return;
          }
          completeLinkPickAfterLease(targetId);
        });
        return true;
      }
      return completeLinkPickAfterLease(targetId);
    },
    [linkEditAllowed, linkMode, onBeginEdit]
  );

  const completeLinkPickAfterLease = useCallback(
    (targetId: string) => {
      if (!linkMode) return false;
      if (targetId === linkMode.fromId) return true; // ignore self; stay in mode
      let result;
      if (linkMode.kind === "attach_native") {
        result = attachNativeParent(linkMode.fromId, targetId, garden);
      } else if (linkMode.kind === "attach_standard") {
        result = attachStandardAncestor(linkMode.fromId, targetId, garden);
      } else {
        const cited = standardAncestorsOf(linkMode.fromId, garden);
        if (!cited.includes(targetId)) {
          setLinkError("Click a cited standard ancestor to detach.");
          return true;
        }
        result = detachStandardAncestor(linkMode.fromId, targetId, garden);
      }
      if (!result.ok) {
        setLinkError(result.error);
        return true;
      }
      setLinkError(null);
      clearLinkMode();
      onGraphEdited?.();
      return true;
    },
    [clearLinkMode, garden, linkMode, onGraphEdited]
  );

  const openIfNotPanning = useCallback(
    (selection: Omit<GardenOpenSelection, "gardenId">) => {
      if (suppressClickRef.current) return;
      if (linkMode) {
        completeLinkPick(selection.focusOsnId);
        return;
      }
      void onOpen({ ...selection, gardenId });
    },
    [completeLinkPick, gardenId, linkMode, onOpen]
  );

  const handleContextAction = useCallback(
    (action: GardenContextAction) => {
      if (!contextMenu) return;
      const osnId = contextMenu.osnId;
      setContextMenu(null);
      setLinkError(null);
      if (!linkEditAllowed(osnId)) {
        setLinkError("This OSN is owned by someone else. Links are read-only.");
        return;
      }
      const run = () => {
      if (action === "detach_native") {
        const result = detachNativeParent(osnId, garden);
        if (result.ok) onGraphEdited?.();
        if (!result.ok) setLinkError(result.error);
        return;
      }
      setGardenLinkPickActive(true);
      setLinkMode({
        kind:
          action === "attach_native"
            ? "attach_native"
            : action === "attach_standard"
              ? "attach_standard"
              : "detach_standard",
        fromId: osnId,
      });
      const hit = nodeIndex.get(osnId);
      if (hit) setCursorBoard({ ...hit.point });
      };
      if (onBeginEdit) {
        void onBeginEdit().then((allowed) => {
          if (!allowed) {
            setLinkError(
              "No editions are allowed during team attestation phase. Review evidences to enable progress."
            );
            return;
          }
          run();
        });
        return;
      }
      run();
    },
    [contextMenu, garden, linkEditAllowed, nodeIndex, onBeginEdit, onGraphEdited]
  );

  useEffect(() => {
    if (!linkMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      clearLinkMode();
      setLinkError(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [clearLinkMode, linkMode]);

  useEffect(() => {
    if (!linkError) return;
    const t = window.setTimeout(() => setLinkError(null), 4000);
    return () => window.clearTimeout(t);
  }, [linkError]);

  // Native wheel listener so preventDefault can block page scroll while zooming.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const prev = scaleRef.current;
      const factor = e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, prev * factor));
      if (Math.abs(next - prev) < 1e-6) return;

      const panNow = panRef.current;
      const lx = (cursorX - panNow.x) / prev;
      const ly = (cursorY - panNow.y) / prev;
      setScale(next);
      setPan({
        x: cursorX - next * lx,
        y: cursorY - next * ly,
      });
    };
    svg.addEventListener("wheel", onWheelNative, { passive: false });
    return () => svg.removeEventListener("wheel", onWheelNative);
  }, []);

  const linkFromPoint = linkMode
    ? nodeIndex.get(linkMode.fromId)?.point
    : null;
  const rubberStroke =
    linkMode?.kind === "attach_standard" ||
    linkMode?.kind === "detach_standard"
      ? "#c026a0"
      : "#6b8cce";

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full min-h-0 overflow-hidden rounded-lg"
      style={{
        background:
          "radial-gradient(ellipse at 50% 40%, #12161f 0%, #07090d 70%, #040506 100%)",
      }}
    >
      {linkMode ? (
        <p className="absolute top-3 left-3 z-10 text-xs text-text-muted bg-black/50 px-2 py-1 rounded pointer-events-none">
          {linkMode.kind === "attach_native"
            ? "Click a native parent · Esc to cancel"
            : linkMode.kind === "attach_standard"
              ? "Click a standard ancestor · Esc to cancel"
              : "Click the standard to detach · Esc to cancel"}
        </p>
      ) : null}
      {linkError ? (
        <p className="absolute top-3 right-3 z-10 text-xs text-red-300 bg-black/60 px-2 py-1 rounded max-w-xs pointer-events-none">
          {linkError}
        </p>
      ) : null}
      <svg
        ref={svgRef}
        width={layout.width}
        height={layout.height}
        className="absolute inset-0 touch-none"
        style={{
          cursor: linkMode
            ? "crosshair"
            : panning || draggingVolumeId
              ? "grabbing"
              : "grab",
        }}
        role="img"
        aria-label="Volume garden — drag empty space to pan, press-drag a volume to move it, scroll to zoom; view is remembered"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onClick={() => {
          if (linkMode && !suppressClickRef.current) {
            clearLinkMode();
            setLinkError(null);
          }
        }}
        onContextMenu={(e) => {
          if (linkMode) {
            e.preventDefault();
            clearLinkMode();
            setLinkError(null);
          }
        }}
      >
        <defs>
          <marker
            id="garden-native-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#6b8cce" />
          </marker>
          <marker
            id="garden-standard-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#c026a0" />
          </marker>
          {layout.volumes.map((vol) => {
            const gradId = `vol-halo-${safeId(vol.volume_root_id)}`;
            const breathT = volumeBreathT(
              vol.volume_root_id,
              pulseVolumeRoots,
              new Set([...holdVolumeRoots, ...reviewHoldRoots]),
              focusBreath
            );
            const peak =
              breathT > 0
                ? HALO_PEAK_NORMAL +
                  (HALO_PEAK_FOCUSED - HALO_PEAK_NORMAL) * breathT
                : HALO_PEAK_NORMAL;
            const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => (
              <stop
                key={t}
                offset={`${t * 100}%`}
                stopColor="#c7d2fe"
                stopOpacity={peak * (1 - t)}
              />
            ));
            return (
              <radialGradient key={gradId} id={gradId}>
                {stops}
              </radialGradient>
            );
          })}
        </defs>

        <g transform={viewTransform}>
        {/* Volume halos — each encloses all of its OSN stars */}
        {layout.volumes.map((vol) => {
          const haloR = volumeHaloRadius(vol);
          const memberCount = Object.keys(vol.nodePositions).length;
          const rootNode = nodeById.get(vol.volume_root_id);
          const volumeName = rootNode?.title || vol.label || vol.volume_root_id;
          const label =
            volumeName.length > 22
              ? `${volumeName.slice(0, 20)}…`
              : volumeName;
          // Center titles stay steady; only volume halos breathe for the cone.
          const titleOpacity = 0.92;
          const rootOwner = rootNode?.owner?.trim() || "";
          const rootHighlight =
            rootOwner && highlightOwners.has(rootOwner)
              ? colorForOwner(rootOwner)
              : null;
          const titleFill = rootHighlight
            ? rgbCss(rootHighlight, titleOpacity)
            : `rgba(255,255,255,${titleOpacity})`;
          const isDraft = isSessionDraftPackageId(vol.package_id);
          const isDragging = draggingVolumeId === vol.volume_root_id;
          return (
            <g
              key={`halo-${vol.volume_root_id}`}
              style={{ cursor: isDragging ? "grabbing" : "grab" }}
              onPointerDown={(e) => beginVolumeDrag(e, vol.volume_root_id)}
              onClick={() =>
                openIfNotPanning({
                  volumeRootId: vol.volume_root_id,
                  focusOsnId: vol.volume_root_id,
                })
              }
            >
              <title>
                {`${isDraft ? "Session draft: " : "Volume: "}${volumeName} (${memberCount} OSN${
                  memberCount === 1 ? "" : "s"
                }) — press-drag to move${
                  isDraft ? " · lost on refresh" : ""
                }`}
              </title>
              <circle
                cx={vol.cx}
                cy={vol.cy}
                r={haloR}
                fill={`url(#vol-halo-${safeId(vol.volume_root_id)})`}
                opacity={isDragging ? 0.92 : 1}
              />
              {isDraft ? (
                <circle
                  cx={vol.cx}
                  cy={vol.cy}
                  r={haloR}
                  fill="none"
                  stroke="rgba(212, 168, 75, 0.55)"
                  strokeWidth={1.25}
                  strokeDasharray="5 4"
                  className="pointer-events-none"
                />
              ) : null}
              <text
                x={vol.cx}
                y={vol.cy}
                textAnchor="middle"
                dominantBaseline="middle"
                className="pointer-events-none select-none"
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  fill: titleFill,
                }}
              >
                {isDraft ? `◇ ${label}` : label}
              </text>
            </g>
          );
        })}

        {/* Lineage threads: native = dashed child→parent with arrow to ancestor */}
        {garden.edges.map((edge, i) => {
          const pts = edgeEndpoints(edge, nodeIndex);
          if (!pts) return null;
          const isStd = edge.kind === "standard";

          let shortened: {
            x1: number;
            y1: number;
            x2: number;
            y2: number;
          } | null;

          if (isStd) {
            // Descendant → standard ancestor: leave descendant halo, stop at cited halo.
            const source = nodeIndex.get(edge.from);
            const cited = nodeIndex.get(edge.to);
            if (!source || !cited) return null;
            const startRim = segmentExitsCircleFromStart(
              pts.x1,
              pts.y1,
              pts.x2,
              pts.y2,
              source.volume.cx,
              source.volume.cy,
              volumeHaloRadius(source.volume)
            );
            if (!startRim) return null;
            const endRim = segmentHitsCircleFromStart(
              startRim.x,
              startRim.y,
              pts.x2,
              pts.y2,
              cited.volume.cx,
              cited.volume.cy,
              volumeHaloRadius(cited.volume)
            );
            if (!endRim) return null;
            shortened = {
              x1: startRim.x,
              y1: startRim.y,
              x2: endRim.x,
              y2: endRim.y,
            };
          } else {
            // Native: descendant → parent. Clear each endpoint's title box.
            const child = nodeIndex.get(edge.to);
            const parent = nodeIndex.get(edge.from);
            if (!child || !parent) return null;
            const childBox = osnTitleBox(edge.to, child);
            const parentBox = osnTitleBox(edge.from, parent);
            shortened = clipSegmentToTitleBoxes(
              pts.x2,
              pts.y2,
              pts.x1,
              pts.y1,
              childBox,
              parentBox
            );
          }

          if (!shortened) return null;

          // Native (same volume): pulse/hold with that volume.
          // Standard: both endpoint volumes must share the same mode; pulse wins.
          let edgeBreathT = 0;
          if (isStd) {
            const source = nodeIndex.get(edge.from);
            const cited = nodeIndex.get(edge.to);
            if (source && cited) {
              const a = source.volume.volume_root_id;
              const b = cited.volume.volume_root_id;
              if (pulseVolumeRoots.has(a) && pulseVolumeRoots.has(b)) {
                edgeBreathT = focusBreath;
              } else if (
                (holdVolumeRoots.has(a) || reviewHoldRoots.has(a)) &&
                (holdVolumeRoots.has(b) || reviewHoldRoots.has(b))
              ) {
                edgeBreathT = 1;
              }
            }
          } else {
            const child = nodeIndex.get(edge.to);
            const parent = nodeIndex.get(edge.from);
            if (
              child &&
              parent &&
              child.volume.volume_root_id === parent.volume.volume_root_id
            ) {
              edgeBreathT = volumeBreathT(
                child.volume.volume_root_id,
                pulseVolumeRoots,
                new Set([...holdVolumeRoots, ...reviewHoldRoots]),
                focusBreath
              );
            }
          }
          const baseOpacity = isStd ? 0.7 : 0.8;
          // Breath amplitude +50% vs prior (peak was base×1.5); clamp opacity at 1.
          const peakOpacity = Math.min(1, baseOpacity * 1.5 * 1.5);
          const opacity =
            edgeBreathT > 0
              ? baseOpacity + (peakOpacity - baseOpacity) * edgeBreathT
              : baseOpacity;
          const baseWidth = isStd ? 1 : 0.9;
          const strokeWidth =
            edgeBreathT > 0
              ? baseWidth * (1 + 0.5 * edgeBreathT)
              : baseWidth;

          return (
            <line
              key={`e-${i}-${edge.from}-${edge.to}`}
              x1={shortened.x1}
              y1={shortened.y1}
              x2={shortened.x2}
              y2={shortened.y2}
              stroke={isStd ? "#c026a0" : "#6b8cce"}
              strokeWidth={strokeWidth}
              strokeDasharray={isStd ? "3 5" : undefined}
              opacity={opacity}
              markerEnd={
                isStd
                  ? "url(#garden-standard-arrow)"
                  : "url(#garden-native-arrow)"
              }
            />
          );
        })}

        {/* OSN hit targets + child labels (volume halo is the only glow) */}
        {layout.volumes.map((vol) =>
          Object.entries(vol.nodePositions).map(([id, point]) => {
            const node = nodeById.get(id);
            const isRoot = id === vol.volume_root_id;
            const name = node?.title || vol.label || id;

            return (
              <g
                key={id}
                style={{
                  cursor:
                    draggingVolumeId === vol.volume_root_id
                      ? "grabbing"
                      : "grab",
                }}
                onPointerDown={(e) =>
                  beginVolumeDrag(e, vol.volume_root_id)
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (linkMode) {
                    clearLinkMode();
                    setLinkError(null);
                    return;
                  }
                  setContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    osnId: id,
                  });
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  const root = volumeRootForOsn(id);
                  if (!root) return;
                  openIfNotPanning({ volumeRootId: root, focusOsnId: id });
                }}
              >
                <title>{isRoot ? `Volume: ${name}` : name}</title>
                <circle cx={point.x} cy={point.y} r={16} fill="transparent" />
                {!isRoot && (() => {
                  const childFocused = Boolean(focusOsnId) && id === focusOsnId;
                  // Extra intensity only; font size stays fixed.
                  const opacity = childFocused
                    ? 0.45 + 0.55 * focusBreath
                    : 0.45;
                  const labelText =
                    name.length > 22 ? `${name.slice(0, 20)}…` : name;
                  const childOwner = node?.owner?.trim() || "";
                  const childHighlight =
                    childOwner && highlightOwners.has(childOwner)
                      ? colorForOwner(childOwner)
                      : null;
                  const fill = childHighlight
                    ? rgbCss(childHighlight, opacity)
                    : `rgba(200,210,230,${opacity})`;
                  return (
                    <text
                      x={point.x}
                      y={point.y + 4}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      className="pointer-events-none select-none"
                      style={{
                        fontSize: 10,
                        fontWeight: childFocused ? 600 : 400,
                        fill,
                      }}
                    >
                      {labelText}
                    </text>
                  );
                })()}
              </g>
            );
          })
        )}

        {/* Haircross: arms clear the focused OSN title; root also clears volume halo */}
        {focusOsnId &&
          (() => {
            const hit = nodeIndex.get(focusOsnId);
            if (!hit) return null;
            const { x, y } = hit.point;
            const isRoot = hit.volume.volume_root_id === focusOsnId;
            const node = nodeById.get(focusOsnId);
            const title =
              node?.title || hit.volume.label || focusOsnId;
            const label =
              title.length > 22 ? `${title.slice(0, 20)}…` : title;
            const fontSize = isRoot ? 12 : 10;
            // Approximate title box half-extents (SVG text has no layout metrics here).
            const textHalfW = (label.length * fontSize * 0.56) / 2 + 4;
            const textHalfH = fontSize * 0.75 + 4;
            let inner = Math.max(textHalfW, textHalfH);
            if (isRoot) {
              inner = Math.max(inner, volumeHaloRadius(hit.volume) + 2);
            }
            const outer = inner + 36;
            const stroke = "rgba(255,255,255,0.9)";
            return (
              <g
                className="pointer-events-none"
                aria-hidden
                opacity={0.55 + 0.45 * focusBreath}
              >
                <line
                  x1={x - outer}
                  y1={y}
                  x2={x - inner}
                  y2={y}
                  stroke={stroke}
                  strokeWidth={1}
                />
                <line
                  x1={x + inner}
                  y1={y}
                  x2={x + outer}
                  y2={y}
                  stroke={stroke}
                  strokeWidth={1}
                />
                <line
                  x1={x}
                  y1={y - outer}
                  x2={x}
                  y2={y - inner}
                  stroke={stroke}
                  strokeWidth={1}
                />
                <line
                  x1={x}
                  y1={y + inner}
                  x2={x}
                  y2={y + outer}
                  stroke={stroke}
                  strokeWidth={1}
                />
              </g>
            );
          })()}

        {/* Rubber-band while picking an ancestor / detach target */}
        {linkFromPoint && cursorBoard ? (
          <line
            x1={linkFromPoint.x}
            y1={linkFromPoint.y}
            x2={cursorBoard.x}
            y2={cursorBoard.y}
            stroke={rubberStroke}
            strokeWidth={1.2}
            strokeDasharray="4 4"
            opacity={0.85}
            className="pointer-events-none"
            markerEnd={
              linkMode?.kind === "attach_standard" ||
              linkMode?.kind === "detach_standard"
                ? "url(#garden-standard-arrow)"
                : "url(#garden-native-arrow)"
            }
          />
        ) : null}
        </g>
      </svg>
      {contextMenu
        ? (() => {
            const node = nodeById.get(contextMenu.osnId);
            const title =
              node?.title ||
              nodeIndex.get(contextMenu.osnId)?.volume.label ||
              contextMenu.osnId;
            return (
              <GardenOsnContextMenu
                x={contextMenu.x}
                y={contextMenu.y}
                osnTitle={title}
                hasNativeParent={Boolean(
                  nativeParentOf(contextMenu.osnId, garden)
                )}
                hasStandardAncestors={
                  standardAncestorsOf(contextMenu.osnId, garden).length > 0
                }
                readOnly={!linkEditAllowed(contextMenu.osnId)}
                onAction={handleContextAction}
                onClose={() => setContextMenu(null)}
              />
            );
          })()
        : null}
    </div>
  );
}
