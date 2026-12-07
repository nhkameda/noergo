import type { LaneDto, LayoutDto, LinkDto, NoteDto } from '@noergo/core/dto';
import { branchColor, type MapLayout } from '@noergo/core/limits';
import { layoutKey, notesByLane, type Data } from './model';

/**
 * The map of a column, as pure data and geometry (ported from the prototype's map.js).
 * The column itself is the centre; every note of it is a node; links between those
 * nodes are the edges. Positions live in node_layouts (view lane_map, view id = column).
 * A note that has no position yet gets one around the centre, computed the same way on
 * every device, and keeps it once anything on the map is written.
 */

export type Shape = 'pill' | 'rounded' | 'rect' | 'ellipse' | 'diamond' | 'plain';
export type Fill = 'solid' | 'soft' | 'outline';
export type Size = 's' | 'm' | 'l';
export type Dash = 'solid' | 'dashed' | 'dotted';
export type Route = 'curve' | 'straight' | 'elbow';
export type Arrow = 'none' | 'end' | 'start' | 'both';
export type Width = 1 | 2 | 3 | 5;

export const SHAPES: readonly Shape[] = ['pill', 'rounded', 'rect', 'ellipse', 'diamond', 'plain'];
export const FILLS: readonly Fill[] = ['solid', 'soft', 'outline'];
export const SIZES: readonly Size[] = ['s', 'm', 'l'];
export const DASHES: readonly Dash[] = ['solid', 'dashed', 'dotted'];
export const ROUTES: readonly Route[] = ['curve', 'straight', 'elbow'];
export const ARROWS: readonly Arrow[] = ['none', 'end', 'start', 'both'];
export const WIDTHS: readonly Width[] = [1, 2, 3, 5];

export interface NodeStyle {
  shape: Shape;
  fill: Fill;
  size: Size;
  color: string | null;
}

export interface EdgeStyle {
  color: string | null;
  width: Width;
  dash: Dash;
  route: Route;
  arrow: Arrow;
}

export const NODE_DEFAULT: NodeStyle = { shape: 'pill', fill: 'soft', size: 'm', color: null };
/** The column itself, at the centre. */
export const ROOT_DEFAULT: NodeStyle = { shape: 'pill', fill: 'solid', size: 'l', color: null };
export const EDGE_DEFAULT: EdgeStyle = { color: null, width: 2, dash: 'solid', route: 'curve', arrow: 'none' };

export type Point = readonly [number, number];
export interface XY {
  x: number;
  y: number;
}
export interface WH {
  w: number;
  h: number;
}
export interface Box extends XY, WH {
  shape: Shape;
}

/** `note:<id>` or `lane:<id>` (the centre). */
export type NodeKey = string;
export const keyOf = (ref: { kind: string; id: string }): NodeKey => `${ref.kind}:${ref.id}`;

export interface MapNode extends XY, NodeStyle {
  key: NodeKey;
  ref: { kind: 'note' | 'lane'; id: string };
  /** False while the position is the computed one (nothing stored yet). */
  placed: boolean;
  note: NoteDto | null;
  title: string;
}

export interface MapEdge {
  id: string;
  from: NodeKey;
  to: NodeKey;
  label: string;
  origin: LinkDto['origin'];
  style: EdgeStyle;
}

export interface LaneMap {
  lane: LaneDto;
  /** The centre first, then the notes in column order. */
  nodes: MapNode[];
  edges: MapEdge[];
}

/** What a new node is assumed to measure before the browser has drawn it. */
export const GUESS: WH = { w: 240, h: 56 };
const EST: WH = { w: 150, h: 42 };

const styleFrom = (l: LayoutDto | undefined, fallback = NODE_DEFAULT): NodeStyle => (l ? { shape: l.shape, fill: l.fill, size: l.size, color: l.color } : fallback);

/**
 * `spots`: which notes nobody placed are given a free spot of their own. `all` (what a write
 * stores) searches one for each. `free` searches only on a free map: laid out from its tree,
 * the layout puts every note itself, so the map on screen skips the search (the costly part
 * of a big map, run again on every change) and such a note sits where the node it hangs from
 * is, or the centre, until the layout moves it. Order and everything else are the same.
 */
export function laneMap(data: Pick<Data, 'lanes' | 'notes' | 'links' | 'layouts'>, laneId: string, spots: 'all' | 'free' = 'all'): LaneMap | null {
  const lane = data.lanes.get(laneId);
  if (!lane || lane.deletedAt !== null) return null;
  const search = spots === 'all' || lane.mapLayout === 'free';
  const layout = (kind: 'note' | 'lane', id: string) => data.layouts.get(layoutKey({ viewKind: 'lane_map', viewId: laneId, nodeKind: kind, nodeId: id }));

  const rootLayout = layout('lane', laneId);
  const root: MapNode = { key: keyOf({ kind: 'lane', id: laneId }), ref: { kind: 'lane', id: laneId }, x: rootLayout?.x ?? 0, y: rootLayout?.y ?? 0, ...styleFrom(rootLayout, ROOT_DEFAULT), placed: !!rootLayout, note: null, title: lane.title };

  const notes = notesByLane(data.notes, [laneId]).get(laneId) ?? [];
  const nodes: MapNode[] = [root];
  const missing: NoteDto[] = [];
  for (const note of notes) {
    const l = layout('note', note.id);
    if (!l) missing.push(note);
    else nodes.push({ key: keyOf({ kind: 'note', id: note.id }), ref: { kind: 'note', id: note.id }, x: l.x, y: l.y, ...styleFrom(l), placed: true, note, title: note.title });
  }
  // A note nobody placed goes next to the node it hangs from (its first link in, by link
  // id), parents before children, else in a ring around the centre. Same spots on every
  // device: guessed sizes, oldest first, so a note added later never moves the ones shown.
  missing.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const inMap = new Set([root.key, ...notes.map((n) => keyOf({ kind: 'note', id: n.id }))]);
  const parentOf = new Map<NodeKey, { key: NodeKey; link: string }>();
  for (const l of data.links.values()) {
    if (l.deletedAt !== null || l.to.kind !== 'note') continue;
    const from = keyOf(l.from);
    const to = keyOf(l.to);
    if (from === to || !inMap.has(from) || !inMap.has(to)) continue;
    const cur = parentOf.get(to);
    if (!cur || l.id < cur.link) parentOf.set(to, { key: from, link: l.id });
  }
  const at = new Map<NodeKey, Box>(nodes.map((n) => [n.key, { x: n.x, y: n.y, ...GUESS, shape: n.shape }]));
  const taken = boxIndex(search ? at.values() : []);
  // ringSpot(root, GUESS, taken), each search starting where the last one stopped: boxes are
  // only ever added here, so a spot of the ring found taken stays taken.
  const ring = search ? ringOf(root) : [];
  let tried = 0;
  const ringSpotNext = (): [number, number] => {
    for (; tried < ring.length; tried++) {
      const [x, y] = ring[tried]!;
      if (taken.clear(x, y, GUESS, 24, 18)) return [x, y];
    }
    return [root.x, root.y + 400];
  };
  let queue = missing;
  while (queue.length) {
    const later: NoteDto[] = [];
    for (const note of queue) {
      const key = keyOf({ kind: 'note', id: note.id });
      const parent = parentOf.get(key)?.key;
      const from = parent ? at.get(parent) : undefined;
      // A parent still to be placed goes first; a cycle falls back to the ring below.
      if (parent && !from) {
        later.push(note);
        continue;
      }
      const spot = !search ? { x: (from ?? root).x, y: (from ?? root).y } : from && parent !== root.key ? childSpot(taken, from, false, root.x) : (([x, y]) => ({ x, y }))(ringSpotNext());
      const box: Box = { ...spot, ...GUESS, shape: 'pill' };
      if (search) taken.add(box);
      at.set(key, box);
      nodes.push({ key, ref: { kind: 'note', id: note.id }, x: spot.x, y: spot.y, ...NODE_DEFAULT, placed: false, note, title: note.title });
    }
    // No progress means what is left waits on itself: place it around the centre.
    if (later.length === queue.length) {
      for (const note of later) {
        const [x, y] = search ? ringSpotNext() : [root.x, root.y];
        const key = keyOf({ kind: 'note', id: note.id });
        const box: Box = { x, y, ...GUESS, shape: 'pill' };
        if (search) taken.add(box);
        at.set(key, box);
        nodes.push({ key, ref: { kind: 'note', id: note.id }, x, y, ...NODE_DEFAULT, placed: false, note, title: note.title });
      }
      break;
    }
    queue = later;
  }

  const present = new Set(nodes.map((n) => n.key));
  const edges: MapEdge[] = [];
  for (const l of data.links.values()) {
    if (l.deletedAt !== null) continue;
    const from = keyOf(l.from);
    const to = keyOf(l.to);
    if (!present.has(from) || !present.has(to)) continue;
    edges.push({ id: l.id, from, to, label: l.label, origin: l.origin, style: { ...EDGE_DEFAULT, ...definedOnly(l.style) } });
  }
  return { lane, nodes, edges };
}

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The edge already joining two nodes, in either direction and of any origin. */
export function edgeBetween(edges: readonly MapEdge[], a: NodeKey, b: NodeKey): MapEdge | undefined {
  return edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}

// ───────────────────────────── placement

/** Whether a `size` box at (x, y) stays clear of `b` by `mx` across or `my` down. */
const clearOf = (b: XY & WH, x: number, y: number, size: WH, mx: number, my: number) => Math.abs(b.x - x) >= (b.w + size.w) / 2 + mx || Math.abs(b.y - y) >= (b.h + size.h) / 2 + my;

/** The side of the square cells boxes are filed in: a power of two, so dividing by it is exact. */
const CELL = 256;
/** A cell's key. Two far cells may share one: their boxes are then tested too, which changes no answer. */
const cellKey = (i: number, j: number) => i * 1_048_576 + j;

/**
 * Boxes filed by where their centre is, so a spot is tested only against the boxes near it.
 * The answer is the one testing every box gives: a box outside the cells looked at is further
 * than any box could reach (plus one unit, so rounding never decides it). A box that cannot be
 * filed (not a finite number) is tested every time; a reach wider than the boxes filed tests
 * them all.
 */
export interface BoxIndex {
  add(b: XY & WH): void;
  /** Whether a `size` box at (x, y) stays clear of every box by `mx` across or `my` down. */
  clear(x: number, y: number, size: WH, mx: number, my: number): boolean;
}

export function boxIndex(boxes: Iterable<XY & WH> = []): BoxIndex {
  const all: (XY & WH)[] = [];
  const odd: (XY & WH)[] = [];
  const cells = new Map<number, (XY & WH)[]>();
  let maxW = 0;
  let maxH = 0;
  const add = (b: XY & WH) => {
    all.push(b);
    if (![b.x, b.y, b.w, b.h].every(Number.isFinite)) return void odd.push(b);
    maxW = Math.max(maxW, b.w);
    maxH = Math.max(maxH, b.h);
    const k = cellKey(Math.floor(b.x / CELL), Math.floor(b.y / CELL));
    const cell = cells.get(k);
    if (cell) cell.push(b);
    else cells.set(k, [b]);
  };
  for (const b of boxes) add(b);
  const clear = (x: number, y: number, size: WH, mx: number, my: number) => {
    const test = (b: XY & WH) => clearOf(b, x, y, size, mx, my);
    const rx = (maxW + size.w) / 2 + mx + 1;
    const ry = (maxH + size.h) / 2 + my + 1;
    const x0 = Math.floor((x - rx) / CELL);
    const x1 = Math.floor((x + rx) / CELL);
    const y0 = Math.floor((y - ry) / CELL);
    const y1 = Math.floor((y + ry) / CELL);
    // Not a finite number, or more cells than there are: every box.
    if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= cells.size)) return all.every(test);
    if (!odd.every(test)) return false;
    for (let i = x0; i <= x1; i++) {
      for (let j = y0; j <= y1; j++) {
        const cell = cells.get(cellKey(i, j));
        if (cell && !cell.every(test)) return false;
      }
    }
    return true;
  };
  return { add, clear };
}

/** Boxes as a list, or filed. */
type Placed = readonly (XY & WH)[] | BoxIndex;
const clearIn = (placed: Placed, x: number, y: number, size: WH, mx: number, my: number) => ('clear' in placed ? placed.clear(x, y, size, mx, my) : placed.every((b) => clearOf(b, x, y, size, mx, my)));

// Angles alternating right and left, so a map is born balanced.
const RING_ANGLES = [0, 180, -32, 148, 32, -148, -64, 116, 64, -116, -90, 90].map((d) => (d * Math.PI) / 180);

/** The spots tried around `c`, in order: widening ellipses. */
function ringOf(c: XY): [number, number][] {
  const out: [number, number][] = [];
  for (let r = 200, ring = 0; r < 8000; r += 90, ring++) {
    for (const base of RING_ANGLES) {
      const a = base + ring * 0.26;
      out.push([Math.round(c.x + Math.cos(a) * r * 1.5), Math.round(c.y + Math.sin(a) * r * 0.8)]);
    }
  }
  return out;
}

/** A free spot on widening ellipses around `c`. */
export function ringSpot(c: XY, size: WH, placed: Placed): [number, number] {
  for (const [x, y] of ringOf(c)) if (clearIn(placed, x, y, size, 24, 18)) return [x, y];
  return [c.x, c.y + 400];
}

export function isFree(boxes: Placed, x: number, y: number, est: WH = EST): boolean {
  return clearIn(boxes, x, y, est, 16, 10);
}

export function freeNear(boxes: Placed, x: number, y: number): XY {
  if (isFree(boxes, x, y)) return { x: Math.round(x), y: Math.round(y) };
  for (let r = 1; r < 30; r++) {
    for (let i = 0; i < 8 * r; i++) {
      const a = (i / (8 * r)) * Math.PI * 2;
      const px = x + Math.cos(a) * r * 80;
      const py = y + Math.sin(a) * r * 40;
      if (isFree(boxes, px, py)) return { x: Math.round(px), y: Math.round(py) };
    }
  }
  return { x: Math.round(x), y: Math.round(y) };
}

export type Side = 'n' | 'e' | 's' | 'w';
const DIR: Record<Side, Point> = { e: [1, 0], w: [-1, 0], n: [0, -1], s: [0, 1] };

/** Where a node linked to `from` goes: away from the centre, on the first free row. */
export function childSpot(boxes: Placed, from: Box, isRoot: boolean, rootX: number, side?: Side): XY {
  const s = side ?? (!isRoot && from.x < rootX ? 'w' : 'e');
  const dir = DIR[s];
  const x0 = from.x + dir[0] * (from.w / 2 + 100 + EST.w / 2);
  const y0 = from.y + dir[1] * (from.h / 2 + 64 + EST.h / 2);
  const perp = dir[0] ? [0, 1] : [1, 0];
  const step = dir[0] ? 58 : 175;
  for (let i = 0; i < 40; i++) {
    const k = Math.ceil(i / 2) * (i % 2 ? 1 : -1);
    const cx = x0 + perp[0]! * k * step;
    const cy = y0 + perp[1]! * k * step;
    if (isFree(boxes, cx, cy)) return { x: Math.round(cx), y: Math.round(cy) };
  }
  return { x: Math.round(x0), y: Math.round(y0) };
}

// ───────────────────────────── layouts from the tree

/** A map laid out from its tree rather than as placed. */
export type TreeMode = Exclude<MapLayout, 'free'>;
export const TREE_MODES: readonly TreeMode[] = ['balanced', 'right', 'down', 'left'];

/**
 * A node of the tree a layout reads: `parent` is the idea it hangs from, the centre for a
 * main branch, or null for an idea linked from nothing above it (it starts a tree of its own).
 * Listed parents first, siblings in column order.
 */
export interface Branch {
  key: NodeKey;
  parent: NodeKey | null;
}

/** From a node's edge to its children's: at the centre, and further out. */
const GAP_ROOT = 84;
const GAP_OUT = 52;
/** Between sibling branches: main ones, ideas, and more when either holds ideas of its own. */
const GAP_MAIN = 30;
const GAP_SIB = 12;
const GAP_GROUP = 12;
/** Downward, between levels and between siblings side by side. */
const GAP_DOWN = 56;
const GAP_SIDE = 22;
/** Trees linked from nothing above, in rows under the map. */
const LOOSE_TOP = 96;
const LOOSE_GAP = 44;
const LOOSE_ROW = 960;

/**
 * Where every node goes when the map is laid out from its tree: each idea beside the one it
 * hangs from (or under it, downward), its own ideas stacked beside it in column order, and
 * no branch over another. Balanced splits the main branches between the sides by the room
 * they take, clockwise from the top right. Ideas hidden by a fold are left out of the room,
 * so the map closes up around a fold; they still get a spot, around the idea that hides
 * them, as if it were open (where they start if the map turns free). Trees that hang from
 * nothing above go in rows under the map. The centre stays where it is.
 */
export function treeLayout(mode: TreeMode, rootKey: NodeKey, root: XY, branches: readonly Branch[], hidden: ReadonlySet<NodeKey>, size: (k: NodeKey) => WH): Map<NodeKey, XY> {
  const kids = new Map<NodeKey, NodeKey[]>();
  const loose: NodeKey[] = [];
  for (const b of branches) {
    if (b.parent === null) loose.push(b.key);
    else {
      const list = kids.get(b.parent);
      if (list) list.push(b.key);
      else kids.set(b.parent, [b.key]);
    }
  }
  const down = mode === 'down';
  const along = (k: NodeKey) => (down ? size(k).w : size(k).h);
  const listOf = (k: NodeKey, full: boolean) => (kids.get(k) ?? []).filter((c) => full || !hidden.has(c));
  const gap = (parent: NodeKey, a: NodeKey, b: NodeKey, full: boolean) =>
    down ? GAP_SIDE + (listOf(a, full).length || listOf(b, full).length ? GAP_SIDE : 0) : (parent === rootKey ? GAP_MAIN : GAP_SIB) + (listOf(a, full).length || listOf(b, full).length ? GAP_GROUP : 0);
  // The room a branch takes across its parent's direction, before and after its own centre:
  // its own size, or its ideas stacked with it halfway between the first and the last.
  interface Room {
    before: number;
    after: number;
  }
  interface Stack {
    centres: number[];
    mid: number;
    length: number;
  }
  // Every walk below keeps the ideas still open on a stack of its own, never on the call
  // stack: a chain of ideas as long as anyone cares to make must not overflow it. Each walk
  // takes the ideas in the order a recursion would, so the layout is the same.
  const memo = [new Map<NodeKey, Room>(), new Map<NodeKey, Room>()];
  /** An idea being measured: its own ideas stacked so far, the first `i` of `list`. */
  interface Measuring {
    k: NodeKey;
    half: number;
    list: readonly NodeKey[];
    i: number;
    cursor: number;
    centres: number[];
  }
  const room = (top: NodeKey, full: boolean): Room => {
    const m = memo[full ? 1 : 0]!;
    const hit = m.get(top);
    if (hit) return hit;
    // While it is measured an idea counts as its own size, so a loop ends.
    const measure = (k: NodeKey): Measuring => {
      const half = along(k) / 2;
      m.set(k, { before: half, after: half });
      return { k, half, list: listOf(k, full), i: 0, cursor: 0, centres: [] };
    };
    const add = (f: Measuring, r: Room) => {
      f.centres.push(f.cursor + r.before);
      f.cursor += r.before + r.after;
      f.i++;
    };
    const open = [measure(top)];
    for (;;) {
      const f = open.at(-1)!;
      if (f.i < f.list.length) {
        const c = f.list[f.i]!;
        if (f.i) f.cursor += gap(f.k, f.list[f.i - 1]!, c, full);
        const r = m.get(c);
        if (r) add(f, r);
        else open.push(measure(c));
        continue;
      }
      let v: Room = { before: f.half, after: f.half };
      if (f.list.length) {
        const mid = (f.centres[0]! + f.centres.at(-1)!) / 2;
        v = { before: Math.max(f.half, mid), after: Math.max(f.half, f.cursor - mid) };
      }
      m.set(f.k, v);
      open.pop();
      const under = open.at(-1);
      if (!under) return v;
      add(under, v);
    }
  };
  const stack = (parent: NodeKey, list: readonly NodeKey[], full: boolean): Stack | null => {
    if (!list.length) return null;
    const centres: number[] = [];
    let cursor = 0;
    for (const [i, c] of list.entries()) {
      if (i) cursor += gap(parent, list[i - 1]!, c, full);
      const r = room(c, full);
      centres.push(cursor + r.before);
      cursor += r.before + r.after;
    }
    return { centres, mid: (centres[0]! + centres.at(-1)!) / 2, length: cursor };
  };

  // Placing is a walk of tasks: an idea, then each of its own with everything below it, then
  // what a fold of it hides, laid out apart and kept where nothing else is.
  type Task =
    | { kind: 'place'; k: NodeKey; at: XY; dir: 1 | -1; full: boolean; into: Map<NodeKey, XY>; seen: Set<NodeKey> }
    | { kind: 'fold'; k: NodeKey; at: XY; dir: 1 | -1; into: Map<NodeKey, XY>; seen: Set<NodeKey> }
    | { kind: 'merge'; from: ReadonlyMap<NodeKey, XY>; into: Map<NodeKey, XY>; seen: ReadonlySet<NodeKey> };
  /** Queues `list`, the ideas hanging from `k` at `at`, each where it goes, the first one on top. */
  const queueKids = (todo: Task[], k: NodeKey, at: XY, dir: 1 | -1, list: readonly NodeKey[], full: boolean, into: Map<NodeKey, XY>, seen: Set<NodeKey>) => {
    const s = stack(k, list, full);
    if (!s) return;
    const spots = list.map((c, i): XY => {
      const across = (down ? at.x : at.y) + s.centres[i]! - s.mid;
      return down
        ? { x: across, y: at.y + size(k).h / 2 + (k === rootKey ? GAP_ROOT : GAP_DOWN) + size(c).h / 2 }
        : { x: at.x + dir * (size(k).w / 2 + (k === rootKey ? GAP_ROOT : GAP_OUT) + size(c).w / 2), y: across };
    });
    for (let i = list.length - 1; i >= 0; i--) todo.push({ kind: 'place', k: list[i]!, at: spots[i]!, dir, full, into, seen });
  };
  const run = (todo: Task[]) => {
    for (let task = todo.pop(); task; task = todo.pop()) {
      if (task.kind === 'merge') {
        for (const [h, p] of task.from) if (!task.into.has(h) && !task.seen.has(h)) task.into.set(h, p);
      } else if (task.kind === 'fold') {
        // What a fold hides, laid out as if open, around the idea that hides it.
        const all = new Map<NodeKey, XY>();
        todo.push({ kind: 'merge', from: all, into: task.into, seen: task.seen });
        queueKids(todo, task.k, task.at, task.dir, listOf(task.k, true), true, all, new Set([task.k]));
      } else {
        const { k, at, dir, full, into, seen } = task;
        if (seen.has(k)) continue;
        seen.add(k);
        into.set(k, at);
        const list = listOf(k, full);
        // After everything below it on show.
        if (!full && list.length < (kids.get(k)?.length ?? 0)) todo.push({ kind: 'fold', k, at, dir, into, seen });
        queueKids(todo, k, at, dir, list, full, into, seen);
      }
    }
  };
  const placeKids = (k: NodeKey, at: XY, dir: 1 | -1, list: readonly NodeKey[], full: boolean, into: Map<NodeKey, XY>, seen: Set<NodeKey>) => {
    const todo: Task[] = [];
    queueKids(todo, k, at, dir, list, full, into, seen);
    run(todo);
  };
  const place = (k: NodeKey, at: XY, dir: 1 | -1, full: boolean, into: Map<NodeKey, XY>, seen: Set<NodeKey>) => run([{ kind: 'place', k, at, dir, full, into, seen }]);

  const out = new Map<NodeKey, XY>();
  // The main branches, around the centre.
  const R = { x: root.x, y: root.y };
  out.set(rootKey, R);
  const seen = new Set<NodeKey>([rootKey]);
  const main = listOf(rootKey, false);
  if (mode === 'balanced' && main.length > 1) {
    // The split that leaves the two sides closest in height, the right one first on a tie.
    const rooms = main.map((c) => room(c, false)).map((r) => r.before + r.after);
    const total = rooms.reduce((t, r) => t + r, 0);
    let best = main.length;
    let bestD = Infinity;
    for (let i = 1, sum = 0; i <= main.length; i++) {
      sum += rooms[i - 1]!;
      const d = Math.abs(total - 2 * sum);
      if (d < bestD - 0.5) [best, bestD] = [i, d];
    }
    placeKids(rootKey, R, 1, main.slice(0, best), false, out, seen);
    // Clockwise: the left side reads from the bottom up.
    placeKids(rootKey, R, -1, main.slice(best).reverse(), false, out, seen);
  } else placeKids(rootKey, R, mode === 'left' ? -1 : 1, main, false, out, seen);

  // Trees from nothing above, each laid out on its own, in rows under the map.
  if (loose.length) {
    const shown = (m: ReadonlyMap<NodeKey, XY>) => [...m].filter(([k]) => !hidden.has(k)).map(([k, p]) => ({ ...p, ...size(k) }));
    const top = bounds(shown(out));
    const trees = loose.map((k) => {
      const into = new Map<NodeKey, XY>();
      place(k, { x: 0, y: 0 }, mode === 'left' ? -1 : 1, false, into, seen);
      return { into, b: bounds(shown(into)) };
    });
    const max = Math.max(LOOSE_ROW, top.x1 - top.x0);
    const rows: (typeof trees)[] = [[]];
    let w = 0;
    for (const t of trees) {
      const tw = t.b.x1 - t.b.x0;
      if (rows.at(-1)!.length && w + tw > max) {
        rows.push([]);
        w = 0;
      }
      rows.at(-1)!.push(t);
      w += tw + LOOSE_GAP;
    }
    let y = top.y1 + LOOSE_TOP;
    for (const row of rows) {
      const rw = row.reduce((t, x) => t + x.b.x1 - x.b.x0, 0) + LOOSE_GAP * (row.length - 1);
      const rh = Math.max(...row.map((x) => x.b.y1 - x.b.y0));
      let x = R.x - rw / 2;
      for (const t of row) {
        const dx = x - t.b.x0;
        const dy = y - t.b.y0;
        for (const [k, p] of t.into) out.set(k, { x: p.x + dx, y: p.y + dy });
        x += t.b.x1 - t.b.x0 + LOOSE_GAP;
      }
      y += rh + LOOSE_GAP;
    }
  }
  for (const [k, p] of out) out.set(k, { x: Math.round(p.x), y: Math.round(p.y) });
  return out;
}

/**
 * The colour each node shows: its own; else the nearest one up its branch; else, for a main
 * branch and what hangs from it, that branch's turn in the branch colours (by its place among
 * the main branches, so a colour never moves to a neighbour); else (the centre, and trees
 * hanging from nothing) the thought's.
 */
export function branchColors(rootKey: NodeKey, branches: readonly Branch[], own: (k: NodeKey) => string | null, thought: string | null): Map<NodeKey, string | null> {
  const out = new Map<NodeKey, string | null>([[rootKey, thought]]);
  let main = 0;
  for (const b of branches) {
    const mine = own(b.key);
    if (b.parent === rootKey) {
      const turn = branchColor(main++, thought);
      out.set(b.key, mine ?? turn);
    } else out.set(b.key, mine ?? (b.parent === null ? thought : (out.get(b.parent) ?? thought)));
  }
  return out;
}

// ───────────────────────────── edges

/** The point on the outline of a shape, in direction (dx, dy) from its centre. */
export function boundary(b: Box, dx: number, dy: number): [number, number] {
  if (!dx && !dy) return [b.x, b.y];
  const hw = b.w / 2;
  const hh = b.h / 2;
  let t: number;
  if (b.shape === 'ellipse') t = 1 / Math.sqrt((dx * dx) / (hw * hw) + (dy * dy) / (hh * hh));
  else if (b.shape === 'diamond') t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else if (b.shape === 'pill' && b.w >= b.h) {
    const r = hh;
    const a = hw - hh;
    if (dy) {
      const ty = r / Math.abs(dy);
      if (Math.abs(dx * ty) <= a) return [b.x + dx * ty, b.y + dy * ty];
    }
    const cx = Math.sign(dx) * a;
    const A = dx * dx + dy * dy;
    const B = -2 * dx * cx;
    const C = cx * cx - r * r;
    t = (-B + Math.sqrt(Math.max(0, B * B - 4 * A * C))) / (2 * A);
  } else t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return [b.x + dx * t, b.y + dy * t];
}

export interface Geometry {
  type: 'line' | 'poly' | 'curve';
  pts: Point[];
}

/** Where an edge runs: side to side along the wider gap, straight centre to centre, or elbowed. */
/** `axis` pins the way the line leaves and arrives (a tree's own direction); else the wider gap decides. */
export function geometry(A: Box, B: Box, route: Route, axis?: 'x' | 'y'): Geometry {
  if (route === 'straight') return { type: 'line', pts: [boundary(A, B.x - A.x, B.y - A.y), boundary(B, A.x - B.x, A.y - B.y)] };
  const gapX = Math.abs(B.x - A.x) - (A.w + B.w) / 2;
  const gapY = Math.abs(B.y - A.y) - (A.h + B.h) / 2;
  const horiz = axis ? axis === 'x' : gapX >= gapY;
  // "Text only" joins along its underline.
  const sideY = (b: Box) => (b.shape === 'plain' ? b.y + b.h / 2 - 1.5 : b.y);
  let p1: Point;
  let p2: Point;
  let dir: Point;
  if (horiz) {
    const sx = B.x >= A.x ? 1 : -1;
    p1 = [A.x + (sx * A.w) / 2, sideY(A)];
    p2 = [B.x - (sx * B.w) / 2, sideY(B)];
    dir = [sx, 0];
  } else {
    const sy = B.y >= A.y ? 1 : -1;
    p1 = [A.x, A.y + (sy * A.h) / 2];
    p2 = [B.x, B.y - (sy * B.h) / 2];
    dir = [0, sy];
  }
  if (route === 'elbow') {
    if (horiz) {
      const mx = (p1[0] + p2[0]) / 2;
      return { type: 'poly', pts: [p1, [mx, p1[1]], [mx, p2[1]], p2] };
    }
    const my = (p1[1] + p2[1]) / 2;
    return { type: 'poly', pts: [p1, [p1[0], my], [p2[0], my], p2] };
  }
  const span = horiz ? Math.abs(p2[0] - p1[0]) : Math.abs(p2[1] - p1[1]);
  const k = Math.max(26, span * 0.5);
  return { type: 'curve', pts: [p1, [p1[0] + dir[0] * k, p1[1] + dir[1] * k], [p2[0] - dir[0] * k, p2[1] - dir[1] * k], p2] };
}

function towards(a: Point, b: Point, d: number): Point {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!L) return a;
  const k = Math.min(d, L * 0.5) / L;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

function neighbor(pts: readonly Point[], i: number, step: 1 | -1): Point {
  for (let j = i + step; j >= 0 && j < pts.length; j += step) {
    if (Math.hypot(pts[j]![0] - pts[i]![0], pts[j]![1] - pts[i]![1]) > 0.5) return pts[j]!;
  }
  return pts[i + step]!;
}

function arrowHead(tip: Point, from: Point, len: number): Point[] {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L;
  const uy = dy / L;
  const bx = tip[0] - ux * len;
  const by = tip[1] - uy * len;
  const hw = len * 0.52;
  return [tip, [bx - uy * hw, by + ux * hw], [bx + uy * hw, by - ux * hw]];
}

/** The SVG path of an edge, its arrow heads (the line stops short of them) and the label point. */
export function buildPath(geo: Geometry, arrow: Arrow, width: number): { d: string; heads: string[]; mid: Point } {
  const pts: Point[] = geo.pts.map((p) => [p[0], p[1]]);
  const len = 7 + width * 2.6;
  const heads: Point[][] = [];
  const last = pts.length - 1;
  if (arrow === 'end' || arrow === 'both') {
    const from = neighbor(geo.pts, last, -1);
    heads.push(arrowHead(geo.pts[last]!, from, len));
    pts[last] = towards(geo.pts[last]!, from, len * 0.7);
  }
  if (arrow === 'start' || arrow === 'both') {
    const from = neighbor(geo.pts, 0, 1);
    heads.push(arrowHead(geo.pts[0]!, from, len));
    pts[0] = towards(geo.pts[0]!, from, len * 0.7);
  }
  const f = (p: Point) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  let d: string;
  let mid: Point;
  if (geo.type === 'curve') {
    d = `M${f(pts[0]!)} C${f(pts[1]!)} ${f(pts[2]!)} ${f(pts[3]!)}`;
    const [a, b, c, q] = geo.pts as [Point, Point, Point, Point];
    mid = [(a[0] + 3 * b[0] + 3 * c[0] + q[0]) / 8, (a[1] + 3 * b[1] + 3 * c[1] + q[1]) / 8];
  } else {
    d = 'M' + pts.map(f).join(' L');
    const g = geo.pts;
    const i = Math.floor((g.length - 1) / 2);
    mid = [(g[i]![0] + g[i + 1]![0]) / 2, (g[i]![1] + g[i + 1]![1]) / 2];
  }
  return { d, heads: heads.map((tri) => `M${tri.map(f).join(' L')} Z`), mid };
}

export function dashArray(dash: Dash, w: number): string | undefined {
  return dash === 'dashed' ? `${w * 4} ${w * 3}` : dash === 'dotted' ? `0.01 ${w * 2.6}` : undefined;
}

/** The path drawn while dragging a new edge out of a handle. */
export function tempPath(from: Box, side: Side, to: XY, target: Box | null): string {
  const dir = DIR[side];
  const sx = from.x + (dir[0] * from.w) / 2;
  const sy = from.y + (dir[1] * from.h) / 2;
  const [ex, ey] = target ? boundary(target, sx - target.x, sy - target.y) : [to.x, to.y];
  const k = Math.max(30, Math.hypot(ex - sx, ey - sy) * 0.4);
  return `M${sx} ${sy} Q${sx + dir[0] * k} ${sy + dir[1] * k} ${ex} ${ey}`;
}

// ───────────────────────────── view

export interface View {
  x: number;
  y: number;
  z: number;
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function bounds(boxes: readonly (XY & WH)[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x - b.w / 2);
    x1 = Math.max(x1, b.x + b.w / 2);
    y0 = Math.min(y0, b.y - b.h / 2);
    y1 = Math.max(y1, b.y + b.h / 2);
  }
  if (!Number.isFinite(x0)) return { x0: -100, y0: -50, x1: 100, y1: 50 };
  return { x0, y0, x1, y1 };
}

/**
 * The view that frames `b` in a canvas of cw × ch, leaving room for the style bar at the bottom.
 * `min` keeps text readable when framing everything would shrink it too far (a phone).
 */
export function viewFor(b: ReturnType<typeof bounds>, cw: number, ch: number, min = 0.2): View {
  const pad = cw < 600 ? 32 : 90;
  const h = ch - 70;
  const z = clamp(Math.min((cw - pad * 2) / Math.max(1, b.x1 - b.x0), (h - pad * 2) / Math.max(1, b.y1 - b.y0)), min, 1.1);
  return { z, x: cw / 2 - ((b.x0 + b.x1) / 2) * z, y: h / 2 - ((b.y0 + b.y1) / 2) * z };
}

/** Under this width the canvas is a phone's. */
const PHONE_WIDTH = 600;
/** On a phone, a whole map framed at this zoom or more still reads. */
const PHONE_READS = 0.6;
/** The smallest a map opens on a phone: the centre still reads, a branch's name just about. */
const PHONE_OPENS = 0.5;

/**
 * The view a map opens with. A wide canvas frames everything. On a phone, everything would
 * often shrink the text past reading; then the centre and its main branches (`main`) are
 * framed instead, so the shape of the map shows, and what hangs from the branches runs off the
 * edges for a finger to bring in. "Fit" still shows it all.
 */
export function openingView(all: readonly (XY & WH)[], main: readonly (XY & WH)[], cw: number, ch: number): View {
  const whole = viewFor(bounds(all), cw, ch);
  if (cw >= PHONE_WIDTH || whole.z >= PHONE_READS || main.length === 0) return whole;
  return viewFor(bounds(main), cw, ch, PHONE_OPENS);
}

/** How long the map rests after the hand last touched it or let go before the camera follows an agent. */
export const FOLLOW_REST_MS = 5000;

/**
 * Whether the camera may follow an agent now: never while a hand is on the map (a press, a
 * drag, a pan or a pinch under way, however long it lasts), and only once the map has rested
 * since the hand last touched it or let go. `touched` and `now` are on one clock.
 */
export function mayFollow(now: number, touched: number, holding: boolean): boolean {
  return !holding && now - touched > FOLLOW_REST_MS;
}

/** How far the map zooms out and in. */
export const MAP_ZOOM = { min: 0.15, max: 3 } as const;

/** Zoom by `factor` keeping the canvas point (cx, cy) still. */
export function zoomAt(v: View, factor: number, cx: number, cy: number): View {
  const z = clamp(v.z * factor, MAP_ZOOM.min, MAP_ZOOM.max);
  return { z, x: cx - ((cx - v.x) / v.z) * z, y: cy - ((cy - v.y) / v.z) * z };
}

export const lerpView = (a: View, b: View, t: number): View => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

/** Black or white text on a colour, whichever reads better. */
export function inkOn(hex: string): '#ffffff' | '#142b45' {
  const lin = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
  return 1.05 / (L + 0.05) >= 2.9 ? '#ffffff' : '#142b45';
}
