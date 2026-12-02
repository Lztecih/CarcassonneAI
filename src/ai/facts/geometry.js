// Constant tables of tile geometry for the rule facts, built once from the tile data.
//
// A kind/rotation pair is indexed gi = kind * 4 + rot (kinds in TILE_IDS order). Half-edges are numbered
// hi = 2 * side + (half 'a' ? 0 : 1); my half (s, 'a') touches the neighbour's (opposite side, 'b').
// An empty cell's requirement is reduced to a "constraint code": 2 bits per side, 0 = no neighbour on that side,
// otherwise the edge type the neighbour demands (1 city, 2 road, 3 field). There are 256 such codes.
'use strict';

const { TILE_IDS, rotated } = require('../../game/tiles');

const KIND_COUNT = TILE_IDS.length;
const KIND_INDEX = Object.fromEntries(TILE_IDS.map((id, i) => [id, i]));
const DELTA_X = [0, 1, 0, -1], DELTA_Y = [-1, 0, 1, 0];
const OPPOSITE_SIDE = [2, 3, 0, 1];
const EDGE_CODE = { C: 1, R: 2, F: 3 };

/**
 * GEOMETRY[gi]: edge codes per side (e), the city / road group on each side (cSide, rSide; -1 = none), the field on each
 * half-edge (fHalf), group counts, pennant, monastery and the cities each field touches on the tile (fC).
 */
const GEOMETRY = new Array(KIND_COUNT * 4);
for (let t = 0; t < KIND_COUNT; t++) for (let r = 0; r < 4; r++) {
  const rf = rotated(TILE_IDS[t], r);
  const e = rf.edges.map(c => EDGE_CODE[c]);
  const cSide = [-1, -1, -1, -1], rSide = [-1, -1, -1, -1], fHalf = [-1, -1, -1, -1, -1, -1, -1, -1];
  rf.cities.forEach((group, i) => group.forEach(s => { cSide[s] = i; }));
  rf.roads.forEach((group, i) => group.forEach(s => { rSide[s] = i; }));
  rf.fields.forEach((f, i) => f.h.forEach(h => { fHalf[2 * (+h[0]) + (h[1] === 'a' ? 0 : 1)] = i; }));
  GEOMETRY[t * 4 + r] = { id: TILE_IDS[t], t, r, e, cSide, rSide, fHalf, nC: rf.cities.length, nR: rf.roads.length,
    nF: rf.fields.length, pen: rf.pennant ? 1 : 0, mon: rf.monastery, fC: rf.fields.map(f => f.c) };
}

// ROTATIONS_OK[c * KIND_COUNT + t]: mask of the rotations of kind t that meet constraint c.
// FIT_MASK[c]: mask of the kinds with at least one such rotation.
const ROTATIONS_OK = new Uint8Array(256 * KIND_COUNT), FIT_MASK = new Int32Array(256);
for (let c = 0; c < 256; c++) for (let t = 0; t < KIND_COUNT; t++) {
  let m = 0;
  for (let r = 0; r < 4; r++) {
    const e = GEOMETRY[t * 4 + r].e;
    let ok = true;
    for (let s = 0; s < 4; s++) { const v = (c >> (2 * s)) & 3; if (v && e[s] !== v) { ok = false; break; } }
    if (ok) m |= 1 << r;
  }
  ROTATIONS_OK[c * KIND_COUNT + t] = m;
  if (m) FIT_MASK[c] |= 1 << t;
}

/** The constraint code of an engine frontier entry (requirement | mask << 12, 3 bits per side). */
function constraintOf(packed) {
  let c = 0;
  for (let s = 0; s < 4; s++) if ((packed >> (12 + 3 * s)) & 7) c |= ((packed >> (3 * s)) & 7) << (2 * s);
  return c;
}

// Per gi and side: the edge code (EDGE_OF), and the sides joined to that side by the tile's own city (SAME_CITY) or
// road (SAME_ROAD) group, as 4-bit masks.
const EDGE_OF = new Uint8Array(KIND_COUNT * 16), SAME_CITY = new Uint8Array(KIND_COUNT * 16), SAME_ROAD = new Uint8Array(KIND_COUNT * 16);
for (let gi = 0; gi < KIND_COUNT * 4; gi++) {
  const geo = GEOMETRY[gi];
  for (let s = 0; s < 4; s++) {
    EDGE_OF[gi * 4 + s] = geo.e[s];
    let mc = 0, mr = 0;
    for (let s2 = 0; s2 < 4; s2++) {
      if (geo.cSide[s] >= 0 && geo.cSide[s2] === geo.cSide[s]) mc |= 1 << s2;
      if (geo.rSide[s] >= 0 && geo.rSide[s2] === geo.rSide[s]) mr |= 1 << s2;
    }
    SAME_CITY[gi * 4 + s] = mc; SAME_ROAD[gi * 4 + s] = mr;
  }
}

// the eight cells around a monastery, in the order the facts visit them: dy outer, dx inner, centre skipped
const RING_DX = [], RING_DY = [];
for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) { RING_DX.push(dx); RING_DY.push(dy); }

/** "x,y" -> [x, y] */
const cellXY = k => { const c = k.indexOf(','); return [+k.slice(0, c), +k.slice(c + 1)]; };
/** Orders cell keys by x, then y. */
const compareCells = (a, b) => { const [ax, ay] = cellXY(a), [bx, by] = cellXY(b); return ax - bx || ay - by; };
const sign = n => (n > 0 ? 1 : n < 0 ? -1 : 0);
/** Index of the lowest set bit of a non-zero mask. */
const lowestBit = m => 31 - Math.clz32(m & -m);

module.exports = { KIND_COUNT, KIND_INDEX, DELTA_X, DELTA_Y, OPPOSITE_SIDE, GEOMETRY, ROTATIONS_OK, FIT_MASK, constraintOf,
  EDGE_OF, SAME_CITY, SAME_ROAD, RING_DX, RING_DY, cellXY, compareCells, sign, lowestBit };
