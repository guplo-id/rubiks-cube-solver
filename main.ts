// Rubik's Cube solver for rubiks-cube-solver-01 (make.fun), by guplo-id.
//
// Method: Kociemba's two-phase algorithm, implemented from scratch for this
// entry. Phase 1 brings the cube into the subgroup G1 (all orientations
// solved, the four middle-layer edges in the middle layer); phase 2 solves it
// inside G1. Both phases are IDA* searches guided by pruning tables that are
// built by breadth-first search when the program starts. To find short
// solutions the driver keeps enumerating phase-1 solutions and completes
// each with an optimal-length phase 2, keeping the best total, all under a
// deterministic work budget counted in search nodes and completed phase-1
// solutions -- never the wall clock -- so two runs write identical bytes.
//
// The cubie move geometry below (which cubie goes where on a face turn, and
// the facelet layout of cube.txt) is the definition the competition's own
// kit shares with its solvers: make.fun's cubie model, ported from cubejs
// 1.3.2 (MIT, Copyright (c) 2013-2017 Petri Lehtinen, Copyright (c) 2018
// Ludovic Fernandez); see NOTICE. Everything else -- coordinates, tables,
// search, budgeting -- is this entry's own work.
//
// Input/output follow the starter's contract: for each id under
// MAKEFUN_INPUT_DIR (default /input) read cube.txt (54 facelets, faces in
// the order U, R, F, D, L, B) and write the solving move string to
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges: UR UF UL UB DR DF DL DB FR FL BL BR (0..11); edges 8..11 are the
// middle-layer ("slice") edges.
// ---------------------------------------------------------------------------

const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// The 18 moves: index = face * 3 + (power - 1), power 1, 2, 3 (clockwise,
// half, counter-clockwise). Applying move m to cube c: the cubie at target
// position i comes from position m.cp[i] / m.ep[i], orientations add.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let power = 1; power <= 3; power++) {
    cur = multiply(cur, BASIC[face]);
    MOVES.push(cur);
  }
}

function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

const FACE_NAMES = 'URFDLB';
function moveName(m) {
  const face = FACE_NAMES[(m / 3) | 0];
  const power = (m % 3) + 1;
  return power === 1 ? face : power === 2 ? face + '2' : face + "'";
}

// Facelet layout of cube.txt (Kociemba's order): face index * 9 + (n - 1).
const F = (face, n) => 9 * 'URFDLB'.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into a cubie cube. Each corner position's
// U/D-coloured facelet fixes its orientation; the rotated colour triple then
// names the cubie. Edges likewise with their two letters in both orders.
function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    for (let k = 0; k < 3; k++) {
      const c = s[fl[k]];
      if (c === 'U' || c === 'D') { ori = k; break; }
    }
    const a = s[fl[ori]], b = s[fl[(ori + 1) % 3]], c = s[fl[(ori + 2) % 3]];
    cp[i] = CORNER_COLOR.indexOf(a + b + c);
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const direct = s[fl[0]] + s[fl[1]];
    const j = EDGE_COLOR.indexOf(direct);
    if (j >= 0) { ep[i] = j; eo[i] = 0; }
    else { ep[i] = EDGE_COLOR.indexOf(s[fl[1]] + s[fl[0]]); eo[i] = 1; }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (corner orientation, 0..2186), flip (edge
// orientation, 0..2047), slice (which 4 of the 12 edge positions hold the
// slice edges, 0..494). Phase 2: corner permutation (0..40319), permutation
// of the 8 UD edges (0..40319), permutation of the 4 slice edges (0..23).
// ---------------------------------------------------------------------------

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

// All 495 sorted 4-subsets of {0..11}, in lexicographic order, and back.
const SLICE_SETS = [];
const SLICE_INDEX = new Map();
for (let a = 0; a < 9; a++) for (let b = a + 1; b < 10; b++)
  for (let c = b + 1; c < 11; c++) for (let d = c + 1; d < 12; d++) {
    SLICE_INDEX.set(a + ',' + b + ',' + c + ',' + d, SLICE_SETS.length);
    SLICE_SETS.push([a, b, c, d]);
  }
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return SLICE_INDEX.get(pos.join(','));
}
// The phase-1 goal: slice edges sitting in the middle layer (positions
// 8..11), corner and edge orientation zero.
const SLICE_GOAL = SLICE_INDEX.get('8,9,10,11');

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permCoord(perm) {
  // Factorial number system rank of a permutation of 0..n-1.
  const n = perm.length;
  let coord = 0;
  for (let i = 0; i < n - 1; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    coord += smaller * FACT[n - 1 - i];
  }
  return coord;
}
function permFromCoord(coord, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (coord / f) | 0;
    coord -= k * f;
    perm[i] = avail.splice(k, 1)[0];
  }
  return perm;
}

// ---------------------------------------------------------------------------
// Coordinate move tables. Each is built by taking a representative cube that
// carries only the coordinate in question, applying each of the 18 moves at
// cubie level, and reading the coordinate back off.
// ---------------------------------------------------------------------------

const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8).fill(0);
    let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x / 3) | 0; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    const cube = { cp: IDENTITY.cp, co, ep: IDENTITY.ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(multiply(cube, MOVES[m]).co);
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12).fill(0);
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (f >> (10 - i)) & 1; sum += eo[i]; }
    eo[11] = sum % 2;
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep: IDENTITY.ep, eo };
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(multiply(cube, MOVES[m]).eo);
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const set = SLICE_SETS[s];
    const ep = new Array(12);
    let si = 0, oi = 0;
    const others = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = 0; i < 12; i++) ep[i] = set.includes(i) ? 8 + si++ : others[oi++];
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(multiply(cube, MOVES[m]).ep);
  }
  const cornerMove = new Uint16Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const cube = { cp: permFromCoord(c, 8), co: IDENTITY.co, ep: IDENTITY.ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) cornerMove[c * 18 + m] = permCoord(multiply(cube, MOVES[m]).cp);
  }
  // Phase-2-only tables: filled for the ten G1 moves (U, U2, U', D, D2, D',
  // R2, L2, F2, B2), the only moves phase 2 ever applies.
  const udEdgeMove = new Uint16Array(40320 * 18);
  const slicePermMove = new Uint8Array(24 * 18);
  for (let c = 0; c < 40320; c++) {
    const ep = permFromCoord(c, 8).concat([8, 9, 10, 11]);
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep, eo: IDENTITY.eo };
    for (const m of G1_MOVES) {
      const nep = multiply(cube, MOVES[m]).ep;
      udEdgeMove[c * 18 + m] = permCoord(nep.slice(0, 8));
    }
  }
  for (let c = 0; c < 24; c++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permFromCoord(c, 4).map((v) => v + 8));
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep, eo: IDENTITY.eo };
    for (const m of G1_MOVES) {
      const nep = multiply(cube, MOVES[m]).ep;
      slicePermMove[c * 18 + m] = permCoord(nep.slice(8).map((v) => v - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cornerMove, udEdgeMove, slicePermMove };
}

// The moves that keep a cube inside G1: all U and D turns, half turns of the
// side faces. Move index = face * 3 + (power - 1); faces U=0, R=1, F=2,
// D=3, L=4, B=5.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ---------------------------------------------------------------------------
// Pruning tables: exact BFS distances of coordinate pairs, built once.
// Phase 1 pairs each orientation coordinate with the slice; phase 2 pairs
// each permutation coordinate with the slice permutation. The search takes
// the max of the two tables as its (admissible) heuristic.
// ---------------------------------------------------------------------------

function bfsPairs(sizeA, sizeB, moveA, moveB, moves, goalA, goalB) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = dist[cur] + 1;
    for (const m of moves) {
      const nxt = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
let T = null; // tables, built by initTables()

function initTables() {
  const mv = buildMoveTables();
  T = {
    ...mv,
    pruneTwist: bfsPairs(2187, 495, mv.twistMove, mv.sliceMove, ALL_MOVES, 0, SLICE_GOAL),
    pruneFlip: bfsPairs(2048, 495, mv.flipMove, mv.sliceMove, ALL_MOVES, 0, SLICE_GOAL),
    pruneCorner: bfsPairs(40320, 24, mv.cornerMove, mv.slicePermMove, G1_MOVES, 0, 0),
    pruneUdEdge: bfsPairs(40320, 24, mv.udEdgeMove, mv.slicePermMove, G1_MOVES, 0, 0),
  };
}

// ---------------------------------------------------------------------------
// Search. Phase 1: IDA* enumeration of move sequences that reach G1, in
// passes of increasing depth cap. Phase 2: IDA* inside G1. Move ordering
// rules (never turn a face that the axis rule makes redundant) keep the
// enumeration free of duplicate states: on one axis the faces must appear in
// increasing face order, and a face may not repeat after an intervening turn
// on the same axis.
// ---------------------------------------------------------------------------

const axisOf = (face) => face % 3; // U,D -> 0; R,L -> 1; F,B -> 2

function moveAllowed(face, prevFace, prevPrevFace) {
  if (prevFace < 0) return true;
  if (axisOf(face) === axisOf(prevFace) && face <= prevFace) return false;
  if (prevPrevFace >= 0 && face === prevPrevFace && axisOf(prevFace) === axisOf(face)) return false;
  return true;
}

// Per-search deterministic budget: search nodes and processed phase-1
// solutions. Counters only -- no clock is ever read.
const BUDGET = { nodes: 0, sols: 0, stop: false, limit: 0 };
const MAX_PHASE1_SOLUTIONS = 20000;
const TARGET_LENGTH = 15; // at or under par for most scrambles; stop early

function dfsPhase1(twist, flip, slice, depth, cap, path, prevFace, prevPrevFace, onSolution) {
  if (BUDGET.stop) return;
  BUDGET.nodes++;
  if (BUDGET.nodes > BUDGET.limit) { BUDGET.stop = true; return; }
  const h = Math.max(T.pruneTwist[twist * 495 + slice], T.pruneFlip[flip * 495 + slice]);
  if (h === 0) {
    // In G1. Only a prefix of exactly the pass's depth counts as this pass's
    // solution; a shorter G1 prefix was (or will be) handled by its own
    // pass, and extending past G1 only lengthens the prefix to a state the
    // enumeration reaches directly.
    if (depth === cap) onSolution(path);
    return;
  }
  if (depth + h > cap) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace, prevPrevFace)) continue;
    path.push(m);
    dfsPhase1(
      T.twistMove[twist * 18 + m], T.flipMove[flip * 18 + m], T.sliceMove[slice * 18 + m],
      depth + 1, cap, path, face, prevFace, onSolution,
    );
    path.pop();
    if (BUDGET.stop) return;
  }
}

// Shortest phase-2 completion of the given coordinates with length <= limit,
// or null. Iterative deepening from the heuristic lower bound.
function solvePhase2(corner, udEdge, slicePerm, limit) {
  const path = [];
  const h0 = Math.max(T.pruneCorner[corner * 24 + slicePerm], T.pruneUdEdge[udEdge * 24 + slicePerm]);
  for (let d = h0; d <= limit; d++) {
    if (dfsPhase2(corner, udEdge, slicePerm, 0, d, path, -1, -1)) return path.slice();
    if (BUDGET.stop) return null;
  }
  return null;
}

function dfsPhase2(corner, udEdge, slicePerm, depth, cap, path, prevFace, prevPrevFace) {
  BUDGET.nodes++;
  if (BUDGET.nodes > BUDGET.limit) { BUDGET.stop = true; return false; }
  const h = Math.max(T.pruneCorner[corner * 24 + slicePerm], T.pruneUdEdge[udEdge * 24 + slicePerm]);
  if (h === 0) return true;
  if (depth + h > cap) return false;
  for (const m of G1_MOVES) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace, prevPrevFace)) continue;
    path.push(m);
    if (dfsPhase2(
      T.cornerMove[corner * 18 + m], T.udEdgeMove[udEdge * 18 + m], T.slicePermMove[slicePerm * 18 + m],
      depth + 1, cap, path, face, prevFace,
    )) return true;
    path.pop();
    if (BUDGET.stop) return false;
  }
  return false;
}

// Combine adjacent turns of one face (e.g. R followed by R2 becomes R').
function simplify(seq) {
  const stack = [];
  for (const m of seq) {
    const face = (m / 3) | 0, power = (m % 3) + 1;
    const top = stack[stack.length - 1];
    if (top && top.face === face) {
      const total = (top.power + power) % 4;
      if (total === 0) stack.pop();
      else stack[stack.length - 1] = { face, power: total };
    } else stack.push({ face, power });
  }
  return stack.map(({ face, power }) => face * 3 + (power - 1));
}

function search(cube, nodeLimit) {
  BUDGET.nodes = 0;
  BUDGET.sols = 0;
  BUDGET.stop = false;
  BUDGET.limit = nodeLimit;
  const twist = twistOf(cube.co), flip = flipOf(cube.eo), slice = sliceOf(cube.ep);
  let best = Infinity;
  let bestSeq = null;
  const h1 = Math.max(T.pruneTwist[twist * 495 + slice], T.pruneFlip[flip * 495 + slice]);

  const onSolution = (path1) => {
    BUDGET.sols++;
    if (BUDGET.sols > MAX_PHASE1_SOLUTIONS) { BUDGET.stop = true; return; }
    // Rebuild the cubie cube after this phase-1 prefix and read phase 2's
    // coordinates off it.
    let c = cube;
    for (const m of path1) c = multiply(c, MOVES[m]);
    const corner = permCoord(c.cp);
    const udEdge = permCoord(c.ep.slice(0, 8));
    const slicePerm = permCoord(c.ep.slice(8).map((v) => v - 8));
    const h2 = Math.max(T.pruneCorner[corner * 24 + slicePerm], T.pruneUdEdge[udEdge * 24 + slicePerm]);
    if (path1.length + h2 >= best) return;
    const limit = best === Infinity ? 26 - path1.length : best - path1.length - 1;
    const path2 = solvePhase2(corner, udEdge, slicePerm, limit);
    if (path2) {
      const total = simplify(path1.concat(path2));
      if (total.length < best) { best = total.length; bestSeq = total; }
    }
  };

  for (let cap = h1; cap < best && cap <= 18 && !BUDGET.stop; cap++) {
    dfsPhase1(twist, flip, slice, 0, cap, [], -1, -1, onSolution);
    if (best <= TARGET_LENGTH) break;
  }
  return bestSeq;
}

// The inverse of a cubie cube: solving it and inverting the solution solves
// the original. Two-phase search is not symmetric in the cube and its
// inverse -- phase 1 is often shallower on one side -- so both are tried.
function inverseCube(cube) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[cube.cp[i]] = i; co[cube.cp[i]] = (3 - cube.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[cube.ep[i]] = i; eo[cube.ep[i]] = cube.eo[i]; }
  return { cp, co, ep, eo };
}

function invertSeq(seq) {
  const out = [];
  for (let i = seq.length - 1; i >= 0; i--) {
    const face = (seq[i] / 3) | 0, power = (seq[i] % 3) + 1;
    const invPower = power === 2 ? 2 : 4 - power;
    out.push(face * 3 + (invPower - 1));
  }
  return out;
}

function solveCube(cube) {
  const direct = search(cube, 20000000);
  if (direct && direct.length <= TARGET_LENGTH) return direct;
  const viaInverse = search(inverseCube(cube), 20000000);
  if (!viaInverse) return direct;
  const inverted = simplify(invertSeq(viaInverse));
  if (!direct || inverted.length < direct.length) return inverted;
  return direct;
}

// ---------------------------------------------------------------------------
// Main: same input/output contract as the kit's starter.
// ---------------------------------------------------------------------------

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  const seq = solveCube(cube);
  if (!seq) throw new Error(`${id}: no solution found within budget`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), seq.map(moveName).join(' ') + '\n');
}
