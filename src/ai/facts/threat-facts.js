// Rule facts about features that can be blocked (families BLOCK and GUARD): BLOCK describes the opponent's features
// from the attacker's view (me), GUARD describes my own features under attack. 20 facts each.
//
// For every unfinished city, road or monastery where the owner has the majority, the facts look at its "holes" (the
// empty cells it still needs) and how many copies in the bag fit each hole. A hole no copy fits makes the feature dead;
// a "kill" is a kind that, laid on some cell, would leave a hole with no fitting copy. Then the facts single out a focus
// city and compute the chances of saving, closing and killing it.
//
// This module answers "what if tile T lay on cell z" without cloning the game: it works on integer tables per call
// (frontier cells indexed 0..n-1, their constraint codes, fit counts and kill masks per constraint). The tables are
// module-level scratch, rewritten at the start of every call, so the module is not re-entrant.
'use strict';

const {
  KIND_COUNT, KIND_INDEX, DELTA_X, DELTA_Y, OPPOSITE_SIDE, GEOMETRY, ROTATIONS_OK, FIT_MASK, constraintOf,
  EDGE_OF, SAME_CITY, SAME_ROAD, RING_DX, RING_DY, lowestBit,
} = require('./geometry');
const { TILE_IDS } = require('../../game/tiles');
const { hitAtLeastOnce, race } = require('./chances');
const { isUnfinished } = require('./join-facts');

const MAX_CELLS = 255;                    // frontier cells per board (a 72-tile board has far fewer)
const GRID_OFFSET = 100, GRID_WIDTH = 2 * GRID_OFFSET + 1;
const MAX_ALIVE = 16;                     // owned features per side (each needs one of the owner's 7 meeples)
const MAX_ZONE_ENTRIES = 64;

// ------------------------------------------------------------------ per-call scratch
const grid = new Int16Array(GRID_WIDTH * GRID_WIDTH);   // frontier index + 1 by position; all zero between calls
const cellKeyOf = new Array(MAX_CELLS).fill(null);
const cellX = new Int32Array(MAX_CELLS), cellY = new Int32Array(MAX_CELLS), gridPos = new Int32Array(MAX_CELLS), cellCons = new Int32Array(MAX_CELLS);
const bagCopies = new Int32Array(KIND_COUNT);
const fitCountOf = new Int32Array(256), killMaskOf = new Int32Array(256);   // per constraint code; -1 = not computed
const inZone = new Uint8Array(MAX_CELLS), seenHole = new Uint8Array(MAX_CELLS), zoneList = new Int32Array(MAX_CELLS);
const ownMask = new Int32Array(MAX_CELLS), adjacentSides = new Int32Array(MAX_CELLS * MAX_ALIVE);
const killBySideEdge = new Int32Array(16);
const entryKind = new Int32Array(MAX_ZONE_ENTRIES), entryFeature = new Int32Array(MAX_ZONE_ENTRIES), entryMask = new Int32Array(MAX_ZONE_ENTRIES);
const entryHole = new Array(MAX_ZONE_ENTRIES).fill(null), entryFace = new Int32Array(MAX_ZONE_ENTRIES);

let game = null, bagLeft = 0, toMove = 0, bagMask = 0, frontierCount = -1, gridUsed = 0;
let rootCache = null, featList = null, holeCache = null, endsCache = null;

/** A position this module was not built for (it does not occur in legal games of the base game). */
function unsupported(reason) { throw new Error('threat facts: unsupported position (' + reason + ')'); }

/**
 * Starts a call on afterstate g: bag tables and caches. `roots` (key -> root) and `features` (the meepled features in
 * first-meeple order) are shared with the join facts of the same call.
 */
function begin(g, roots, features) {
  game = g; bagLeft = g.bagTotal; toMove = g.cur; frontierCount = -1; gridUsed = 0;
  bagMask = 0;
  for (let t = 0; t < KIND_COUNT; t++) { const n = g.bag[TILE_IDS[t]] || 0; bagCopies[t] = n; if (n > 0) bagMask |= 1 << t; }
  fitCountOf.fill(-1);
  rootCache = roots; holeCache = new Map(); endsCache = new Map();
  featList = features;
  return { bag: bagCopies, bagMask };
}
/** Ends a call: clears the grid and drops every reference to the game. */
function end() {
  for (let i = 0; i < gridUsed; i++) grid[gridPos[i]] = 0;
  gridUsed = 0; frontierCount = -1;
  game = null; rootCache = null; featList = null; holeCache = null; endsCache = null;
  for (let i = 0; i < MAX_ZONE_ENTRIES; i++) entryHole[i] = null;
  for (let i = 0; i < MAX_CELLS; i++) cellKeyOf[i] = null;
}

function find(k) { let r = rootCache.get(k); if (r === undefined) { r = game.uf.find(k); rootCache.set(k, r); } return r; }
/** Copies that fit constraint c; also sets killMaskOf[c] = the kinds whose last fitting copy this is (all, if none fits). */
function fitCount(c) {
  let n = fitCountOf[c];
  if (n < 0) {
    const m = FIT_MASK[c] & bagMask;
    n = 0;
    for (let x = m; x; x &= x - 1) n += bagCopies[lowestBit(x)];
    fitCountOf[c] = n; killMaskOf[c] = n === 0 ? bagMask : n === 1 ? m : 0;
  }
  return n;
}
function killMask(c) { if (fitCountOf[c] < 0) fitCount(c); return killMaskOf[c]; }
/** Copies in the bag of the kinds in `mask`. */
function copiesOf(mask) { let n = 0; for (let x = mask & bagMask; x; x &= x - 1) n += bagCopies[lowestBit(x)]; return n; }
function cellAt(x, y) {
  if (x < -GRID_OFFSET || x > GRID_OFFSET || y < -GRID_OFFSET || y > GRID_OFFSET) return -1;
  return grid[(x + GRID_OFFSET) * GRID_WIDTH + y + GRID_OFFSET] - 1;
}
// parses an integer cell key "x,y" into parsedX, parsedY
let parsedX = 0, parsedY = 0;
function parseKey(k) {
  let i = 0, x = 0, y = 0, negX = false;
  const n = k.length;
  if (k.charCodeAt(0) === 45) { negX = true; i = 1; }
  for (; i < n; i++) { const ch = k.charCodeAt(i); if (ch === 44) break; x = x * 10 + ch - 48; }
  i++;
  let negY = false;
  if (k.charCodeAt(i) === 45) { negY = true; i++; }
  for (; i < n; i++) y = y * 10 + k.charCodeAt(i) - 48;
  parsedX = negX ? -x : x; parsedY = negY ? -y : y;
}
function cellOfKey(k) { parseKey(k); return cellAt(parsedX, parsedY); }
// index the frontier (in the engine's frontier order) on first use
function indexFrontier() {
  if (frontierCount >= 0) return;
  frontierCount = 0;
  for (const [k, packed] of game.frontier) {
    parseKey(k);
    if (parsedX < -GRID_OFFSET + 1 || parsedX > GRID_OFFSET - 1 || parsedY < -GRID_OFFSET + 1 || parsedY > GRID_OFFSET - 1) unsupported('frontier outside the grid');
    if (frontierCount >= MAX_CELLS) unsupported('too many frontier cells');
    const pos = (parsedX + GRID_OFFSET) * GRID_WIDTH + parsedY + GRID_OFFSET;
    if (grid[pos] !== 0) unsupported('duplicate frontier cell');
    grid[pos] = frontierCount + 1; gridPos[gridUsed++] = pos;
    cellKeyOf[frontierCount] = k; cellX[frontierCount] = parsedX; cellY[frontierCount] = parsedY; cellCons[frontierCount] = constraintOf(packed);
    frontierCount++;
  }
}

// frontier indices of the open ends of a city or road root
function rootEnds(R) {
  let list = endsCache.get(R);
  if (list) return list;
  list = [];
  for (const k of game.uf.pay.get(R).ends) { const i = cellOfKey(k); if (i < 0) unsupported('end not in the frontier'); list.push(i); }
  endsCache.set(R, list);
  return list;
}

/**
 * The hole record of frontier cell z for kind 'c' or 'r': which sides have a tile (has), the root on each side (root),
 * the sides showing the same root (sameRootSides), and per side about that root: how many other ends it has
 * (otherEnds), which sides of z are such ends (adjacentEnds), and the kill masks of its other ends (otherEndKills).
 */
function holeRecord(z, kind) {
  const key = z * 2 + (kind === 'c' ? 0 : 1);
  let h = holeCache.get(key);
  if (h) return h;
  const x = cellX[z], y = cellY[z];
  h = { has: 0, root: [null, null, null, null], sameRootSides: [0, 0, 0, 0], otherEnds: [0, 0, 0, 0], adjacentEnds: [0, 0, 0, 0], otherEndKills: [0, 0, 0, 0], otherEndKillsAll: 0 };
  for (let s = 0; s < 4; s++) {
    const nk = (x + DELTA_X[s]) + ',' + (y + DELTA_Y[s]);
    const nb = game.board.get(nk);
    if (!nb) continue;
    h.has |= 1 << s;
    const ng = GEOMETRY[KIND_INDEX[nb.id] * 4 + nb.rot], i = (kind === 'c' ? ng.cSide : ng.rSide)[OPPOSITE_SIDE[s]];
    if (i >= 0) h.root[s] = find(kind + '|' + nk + '|' + i);
  }
  for (let s = 0; s < 4; s++) {
    const R = h.root[s];
    if (R === null) continue;
    let same = 0;
    for (let s2 = 0; s2 < 4; s2++) if (h.root[s2] === R) same |= 1 << s2;
    h.sameRootSides[s] = same;
    let otherEnds = 0, adjacent = 0, otherKills = 0;
    for (const e of rootEnds(R)) {
      if (e === z) continue;
      otherEnds++;
      const dx = cellX[e] - x, dy = cellY[e] - y;
      if (dx === 0 && dy === -1) adjacent |= 1; else if (dx === 1 && dy === 0) adjacent |= 2;
      else if (dx === 0 && dy === 1) adjacent |= 4; else if (dx === -1 && dy === 0) adjacent |= 8;
      else otherKills |= killMask(cellCons[e]);
    }
    h.otherEnds[s] = otherEnds; h.adjacentEnds[s] = adjacent; h.otherEndKills[s] = otherKills; h.otherEndKillsAll |= otherKills;
  }
  holeCache.set(key, h);
  return h;
}
function sidesFacing(h, R) { let m = 0; for (let s = 0; s < 4; s++) if (h.root[s] === R) m |= 1 << s; return m; }
/** Sides of tile gi whose segment ends up in one feature with the segments on the sides `face`. */
function groupSides(sameSegment, gi, has, sameRootSides, face) {
  let joined = 0, add = face;
  while (add) {
    let seg = 0;
    for (let s = 0; s < 4; s++) if ((add >> s) & 1) seg |= sameSegment[gi * 4 + s];
    seg &= ~joined;
    if (!seg) break;
    joined |= seg;
    add = 0;
    const tiled = seg & has;
    for (let s = 0; s < 4; s++) if ((tiled >> s) & 1) add |= sameRootSides[s];
    add &= ~joined;
  }
  return joined;
}
/** Kinds with a placement on the single hole of city f that finishes it (0 unless the city has exactly one hole). */
function closersMask(f) {
  if (f.holes.length !== 1) return 0;
  const z = f.holes[0], h = holeRecord(z, 'c'), face = sidesFacing(h, f.root);
  if (!face) return 0;
  const c = cellCons[z];
  let m = 0;
  for (let t = 0; t < KIND_COUNT; t++) {
    if (!bagCopies[t]) continue;
    const rots = ROTATIONS_OK[c * KIND_COUNT + t];
    for (let r = 0; r < 4; r++) if ((rots >> r) & 1) {
      const gm = groupSides(SAME_CITY, t * 4 + r, h.has, h.sameRootSides, face);
      if (gm & ~h.has) continue;
      let otherEnds = 0;
      for (let s = 0; s < 4; s++) if ((gm >> s) & 1) otherEnds += h.otherEnds[s];
      if (otherEnds === 0) { m |= 1 << t; break; }
    }
  }
  return m;
}
function drawsOf(seat) { return seat === toMove ? Math.ceil(bagLeft / 2) : Math.floor(bagLeft / 2); }

// ------------------------------------------------------------------ BLOCK / GUARD
/**
 * The 20 threat facts on the features of `owner` (attacked by the other seat) into o[0..19]:
 *  0-2  holes fitted by 0, 1-2, 3+ copies       3-4  points and meeples on dead cities / features
 *  5-6  points and meeples on tight features     7    cells where some kind would kill a feature
 *  8-10 what the last tile laid changed          11-19 the focus city: points, saving / closing / killing copies and
 *                                                     chances, and who draws first
 */
function threatFacts(owner, o) {
  const attacker = 1 - owner;
  for (let i = 0; i < 20; i++) o[i] = 0;
  if (game.phase === 'end' || !bagLeft) return;
  indexFrontier();
  const owned = featList.filter(f => (f.p.t === 'c' || f.p.t === 'r' || f.p.t === 'm') && f.cnt[owner] > f.cnt[attacker] && isUnfinished(f.p))
    .sort((a, b) => (a.root < b.root ? -1 : 1));
  for (let i = 0; i < frontierCount; i++) { seenHole[i] = 0; inZone[i] = 0; }
  let holes0 = 0, holes12 = 0, holes3p = 0, deadPts = 0, deadMeeples = 0, tightPts = 0, tightMeeples = 0;
  const feats = [];
  for (const f0 of owned) {
    const p = f0.p, kind = p.t === 'c' ? 0 : p.t === 'r' ? 1 : 2, hs = [];
    if (kind === 2) {
      for (let j = 0; j < 8; j++) { const i = cellAt(p.x + RING_DX[j], p.y + RING_DY[j]); if (i >= 0) hs.push(i); }
    } else {
      for (const k of p.ends) { const i = cellOfKey(k); if (i < 0) unsupported('end not in the frontier'); hs.push(i); }
    }
    let minFit = Infinity, dead = false, holeKills = 0;
    for (const h of hs) {
      const c = cellCons[h], v = fitCount(c);
      if (v < minFit) minFit = v;
      if (v === 0) dead = true;
      holeKills |= killMaskOf[c];
      if (!seenHole[h]) { seenHole[h] = 1; if (v === 0) holes0++; else if (v <= 2) holes12++; else holes3p++; }
    }
    if (minFit === Infinity) minFit = bagLeft;
    if (kind === 2 && bagLeft < 8 - p.n) dead = true;
    const f = { entry: f0, root: f0.root, p, kind, holes: hs, minFit, dead, pts: kind === 0 ? p.tiles.size + (p.pen || 0) : 0, own: f0.cnt[owner],
      holeKills, killers: 0, killerCopies: 0, hole: -1, savers: 0, saverCopies: 0, saverKillerCopies: 0, closers: null };
    feats.push(f);
    if (dead) { deadPts += f.pts; deadMeeples += f.own; } else if (minFit <= 2) { tightPts += f.pts; tightMeeples += f.own; }
  }
  o[0] = holes0; o[1] = holes12; o[2] = holes3p; o[3] = deadPts; o[4] = deadMeeples; o[5] = tightPts; o[6] = tightMeeples;
  const alive = feats.filter(f => !f.dead);
  o[7] = countKillCells(alive);
  if (game.lastPlaced) lastTileFacts(owner, feats, o);
  focusCityFacts(owner, attacker, alive, o);
}

// The cells where some bag kind, laid there, would kill a living feature; also collects per city the kinds that kill it
// (killers). Cells far from every feature can only kill through a hole's last copy.
function countKillCells(alive) {
  let nKill = 0;
  if (!alive.length) return 0;
  const nA = alive.length;
  if (nA > MAX_ALIVE) unsupported('too many owned features');
  let nZone = 0;
  const touch = i => {
    if (!inZone[i]) { inZone[i] = 1; zoneList[nZone++] = i; ownMask[i] = 0; for (let a = 0; a < nA; a++) adjacentSides[i * MAX_ALIVE + a] = 0; }
  };
  // the zone: the holes of every feature and the frontier cells beside them (ownMask: features this cell is a hole
  // of; adjacentSides: per feature, the sides of this cell that face one of its holes)
  for (let ai = 0; ai < nA; ai++) {
    const f = alive[ai];
    if (f.kind !== 2) {
      for (const h of f.holes) {
        touch(h); ownMask[h] |= 1 << ai;
        for (let s = 0; s < 4; s++) {
          const n = cellAt(cellX[h] + DELTA_X[s], cellY[h] + DELTA_Y[s]);
          if (n >= 0) { touch(n); adjacentSides[n * MAX_ALIVE + ai] |= 1 << OPPOSITE_SIDE[s]; }
        }
      }
    } else {
      const mx = f.p.x, my = f.p.y;
      for (let j = 0; j < 8; j++) {
        const x = mx + RING_DX[j], y = my + RING_DY[j], i = cellAt(x, y);
        if (i < 0 && game.board.has(x + ',' + y)) continue;   // an occupied ring cell
        if (i >= 0) touch(i);
        for (let s = 0; s < 4; s++) {
          const n = cellAt(x + DELTA_X[s], y + DELTA_Y[s]);
          if (n >= 0) { touch(n); adjacentSides[n * MAX_ALIVE + ai] |= 1 << OPPOSITE_SIDE[s]; }
        }
      }
    }
  }
  // a cell unrelated to a city kills it only by taking the last copy that fits one of its holes
  let far = 0;
  for (let i = 0; i < frontierCount; i++) if (!inZone[i]) far |= FIT_MASK[cellCons[i]];
  far &= bagMask;
  for (let ai = 0; ai < nA; ai++) {
    const f = alive[ai];
    if (f.kind !== 0 || !f.holeKills) continue;
    let unrelated = far;
    for (let q = 0; q < nZone; q++) {
      const z = zoneList[q];
      if (!((ownMask[z] >> ai) & 1) && !adjacentSides[z * MAX_ALIVE + ai]) unrelated |= FIT_MASK[cellCons[z]] & bagMask;
    }
    f.killers |= f.holeKills & unrelated;
  }
  // the zone cells, exactly: every fitting kind and rotation
  for (let q = 0; q < nZone; q++) {
    const z = zoneList[q], c = cellCons[z], fitting = FIT_MASK[c] & bagMask;
    if (!fitting) continue;
    let nE = 0, sides = 0, otherKillsAny = 0;
    const zx = cellX[z], zy = cellY[z];
    for (let ai = 0; ai < nA; ai++) {
      const f = alive[ai];
      if (f.kind !== 2 && ((ownMask[z] >> ai) & 1)) {
        // z is a hole of this city / road: the tile laid there may extend it
        const h = holeRecord(z, f.kind === 0 ? 'c' : 'r'), face = sidesFacing(h, f.root);
        if (!face) unsupported('no side faces the root at its hole');
        entryKind[nE] = f.kind === 0 ? 2 : 3; entryFeature[nE] = ai; entryMask[nE] = 0; entryHole[nE] = h; entryFace[nE] = face; nE++;
        sides |= ~h.has & 15; otherKillsAny |= h.otherEndKillsAll;
        continue;
      }
      const adj = adjacentSides[z * MAX_ALIVE + ai];
      if (!adj) continue;
      if (f.kind === 0) {
        // z is beside a hole of this city: its other holes can lose their last copy
        let otherHoleKills = 0;
        for (const h of f.holes) {
          const dx = cellX[h] - zx, dy = cellY[h] - zy;
          if ((dx === 0 && (dy === 1 || dy === -1)) || (dy === 0 && (dx === 1 || dx === -1))) continue;
          otherHoleKills |= killMaskOf[cellCons[h]];
        }
        f.killers |= otherHoleKills & fitting;
        entryKind[nE] = 0;
      } else if (f.kind === 1) entryKind[nE] = 1;
      else {
        const inRing = Math.abs(zx - f.p.x) <= 1 && Math.abs(zy - f.p.y) <= 1, neighbours = f.p.n + (inRing ? 1 : 0);
        if (neighbours === 8) continue;
        entryKind[nE] = 1;
      }
      entryFeature[nE] = ai; entryMask[nE] = adj; entryHole[nE] = null; nE++;
      sides |= adj;
    }
    if (!nE) continue;
    // per side of z and edge type shown there: the kinds whose last fitting copy the neighbouring cell would lose
    let killsHere = 0;
    for (let d = 0; d < 4; d++) if ((sides >> d) & 1) {
      const n = cellAt(zx + DELTA_X[d], zy + DELTA_Y[d]), c0 = n >= 0 ? cellCons[n] : 0, shift = 2 * OPPOSITE_SIDE[d];
      for (let edge = 1; edge <= 3; edge++) { const km = killMask((c0 | edge << shift) & 255); killBySideEdge[d * 4 + edge] = km; killsHere |= km; }
    }
    const need = fitting & (killsHere | otherKillsAny);
    let isKill = false;
    for (let x = need; x; x &= x - 1) {
      const t = lowestBit(x), rots = ROTATIONS_OK[c * KIND_COUNT + t];
      for (let r = 0; r < 4; r++) if ((rots >> r) & 1) {
        const gi = t * 4 + r;
        let killedSides = 0;
        for (let d = 0; d < 4; d++) if ((sides >> d) & 1) if ((killBySideEdge[d * 4 + EDGE_OF[gi * 4 + d]] >> t) & 1) killedSides |= 1 << d;
        for (let e = 0; e < nE; e++) {
          const k = entryKind[e];
          if (k === 0) {
            if (killedSides & entryMask[e]) { isKill = true; alive[entryFeature[e]].killers |= 1 << t; }
          } else if (k === 1) {
            if (killedSides & entryMask[e]) isKill = true;
          } else {
            const h = entryHole[e], gm = groupSides(k === 2 ? SAME_CITY : SAME_ROAD, gi, h.has, h.sameRootSides, entryFace[e]);
            const open = gm & ~h.has, tiled = gm & h.has;
            let otherEnds = 0, adjacent = 0, otherKills = 0;
            for (let s = 0; s < 4; s++) if ((tiled >> s) & 1) { otherEnds += h.otherEnds[s]; adjacent |= h.adjacentEnds[s]; otherKills |= h.otherEndKills[s]; }
            if (!open && !otherEnds) continue;   // the tile finishes the feature
            const geometric = (killedSides & (open | adjacent)) !== 0;
            if (geometric) isKill = true;
            if (k === 2 && (geometric || ((otherKills >> t) & 1))) alive[entryFeature[e]].killers |= 1 << t;
          }
        }
      }
    }
    if (isKill) nKill++;
  }
  return nKill;
}

// facts 8-10: features whose holes the last tile made dead or tight (read directly on the board)
function lastTileFacts(owner, feats, o) {
  const lp = game.lastPlaced, t = lp.x + ',' + lp.y, onMonastery = 'm|' + t, onTile = '|' + t + '|';
  // copies that would fit cell (ex, ey) if the tile on `skip` were not there
  const fitWithout = (ex, ey, skip) => {
    let c = 0, any = false;
    for (let s = 0; s < 4; s++) {
      const nk = (ex + DELTA_X[s]) + ',' + (ey + DELTA_Y[s]);
      if (nk === skip) continue;
      const nb = game.board.get(nk);
      if (nb) { any = true; c |= GEOMETRY[KIND_INDEX[nb.id] * 4 + nb.rot].e[OPPOSITE_SIDE[s]] << (2 * s); }
    }
    return any ? fitCount(c) : bagLeft;
  };
  const facedByOldTile = (ex, ey, f) => {
    const kind = f.p.t;
    for (let s = 0; s < 4; s++) {
      const nk = (ex + DELTA_X[s]) + ',' + (ey + DELTA_Y[s]);
      if (nk === t) continue;
      const nb = game.board.get(nk);
      if (!nb) continue;
      const ng = GEOMETRY[KIND_INDEX[nb.id] * 4 + nb.rot], i = (kind === 'c' ? ng.cSide : ng.rSide)[OPPOSITE_SIDE[s]];
      if (i >= 0 && find(kind + '|' + nk + '|' + i) === f.root) return true;
    }
    return false;
  };
  for (const f of feats) {
    const segs = f.entry.segs[owner];
    let all = true;
    for (const seg of segs) if (!(seg === onMonastery || seg.includes(onTile))) { all = false; break; }
    if (all) continue;   // claimed by the last tile itself
    let before = Infinity;
    if (f.kind === 2) {
      for (let j = 0; j < 8; j++) {
        const kx = f.p.x + RING_DX[j], ky = f.p.y + RING_DY[j], k = kx + ',' + ky;
        if (k === t) { before = Math.min(before, Math.max(1, fitWithout(kx, ky, null))); continue; }
        if (game.board.has(k)) continue;
        let touches = false;
        for (let s = 0; s < 4; s++) { const nk = (kx + DELTA_X[s]) + ',' + (ky + DELTA_Y[s]); if (nk !== t && game.board.has(nk)) touches = true; }
        if (touches) before = Math.min(before, fitWithout(kx, ky, t));
      }
    } else {
      for (const e of f.holes) if (facedByOldTile(cellX[e], cellY[e], f)) before = Math.min(before, fitWithout(cellX[e], cellY[e], t));
      if (f.p.tiles.has(t)) before = Math.min(before, Math.max(1, fitWithout(lp.x, lp.y, null)));
    }
    if (before === Infinity) before = bagLeft;
    const now = f.minFit;
    if (before >= 1 && now === 0) { o[8] += f.own; o[9] += f.pts; }
    if (before >= 3 && now >= 1 && now <= 2) o[10]++;
  }
}

// facts 11-19: the focus city (one that can be killed first, then the most points, the tightest, the most killers)
function focusCityFacts(owner, attacker, alive, o) {
  const cities = alive.filter(f => f.kind === 0);
  if (!cities.length) return;
  for (const f of cities) f.killerCopies = copiesOf(f.killers);
  // its weakest hole: fewest fitting copies, then fewest fitting copies that are also killers; ties by x, y
  const pickHole = f => {
    const hs = f.holes.slice().sort((a, b) => cellX[a] - cellX[b] || cellY[a] - cellY[b]);
    let e = hs[0], fe = fitCountOf[cellCons[e]], eb = copiesOf(FIT_MASK[cellCons[e]] & bagMask & f.killers);
    for (const h of hs) {
      const v = fitCountOf[cellCons[h]];
      if (v > fe) continue;
      const bo = copiesOf(FIT_MASK[cellCons[h]] & bagMask & f.killers);
      if (v < fe || bo < eb) { e = h; fe = v; eb = bo; }
    }
    f.hole = e; f.savers = FIT_MASK[cellCons[e]] & bagMask; f.saverCopies = copiesOf(f.savers); f.saverKillerCopies = eb; f.closers = null;
  };
  const closingCopies = f => { if (f.closers === null) f.closers = closersMask(f); return copiesOf(f.closers); };
  cities.sort((a, b) => (b.killerCopies > 0) - (a.killerCopies > 0) || b.pts - a.pts || a.minFit - b.minFit || b.killerCopies - a.killerCopies || (a.root < b.root ? -1 : 1));
  let f = cities[0];
  pickHole(f);
  for (let i = 1; i < cities.length; i++) {
    const c = cities[i];
    if (c.killerCopies !== f.killerCopies || c.pts !== f.pts || c.minFit !== f.minFit || (c.killerCopies > 0) !== (f.killerCopies > 0)) break;
    pickHole(c);
    if (c.saverCopies < f.saverCopies || (c.saverCopies === f.saverCopies && (closingCopies(c) < closingCopies(f) || (closingCopies(c) === closingCopies(f) && c.saverKillerCopies < f.saverKillerCopies)))) f = c;
  }
  const savers = f.savers, closers = f.closers === null ? closersMask(f) : f.closers;
  const ownerDraws = drawsOf(owner), attackerDraws = drawsOf(attacker);
  const saveK = copiesOf(savers), closeK = copiesOf(closers), killK = f.killerCopies;
  o[11] = f.pts; o[12] = saveK; o[13] = closeK; o[14] = killK;
  o[15] = hitAtLeastOnce(saveK, bagLeft, ownerDraws); o[16] = hitAtLeastOnce(closeK, bagLeft, ownerDraws); o[17] = hitAtLeastOnce(killK, bagLeft, attackerDraws);
  // who draws first: the owner a saver, or the attacker a killer
  const both = copiesOf(savers & f.killers), ownerOnly = copiesOf(savers & ~f.killers), attackerOnly = copiesOf(f.killers & ~savers);
  const r = toMove === owner ? race(ownerOnly, attackerOnly, both, bagLeft, bagLeft) : race(attackerOnly, ownerOnly, both, bagLeft, bagLeft);
  const ownerFirst = toMove === owner ? r.p1 : r.p2, attackerFirst = toMove === owner ? r.p2 : r.p1;
  o[19] = ownerFirst; o[18] = attackerFirst;
}

module.exports = { begin, end, threatFacts };
