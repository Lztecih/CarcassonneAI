// Tile data of the Carcassonne base game (72 tiles, 24 kinds A..X) and the rotated view of a tile.
//
// Edge indices: 0 = N, 1 = E, 2 = S, 3 = W. Edge types: 'C' city, 'R' road, 'F' field.
// Fields use half-edges "<edge><half>": half 'a' is the half next to the corner clockwise BEFORE the edge, 'b' the half
// next to the corner clockwise AFTER it:
//     0a = NW half of N, 0b = NE | 1a = NE half of E, 1b = SE | 2a = SE half of S, 2b = SW | 3a = SW half of W, 3b = NW
// Between two neighbouring tiles, my (side, 'a') touches the neighbour's (opposite side, 'b').
//
//   cities   groups of connected city edges on the tile (separate groups are separate cities)
//   roads    groups of connected road edges (a single edge is a road that ends on the tile)
//   fields   { h: [half-edges], c: [indices of the city groups this field touches on this tile] }
//   pennant  the city has a coat of arms (only tiles with exactly one city group have one)
'use strict';

const TILES = {
  A: { count: 2, edges: 'FFRF', cities: [], roads: [[2]], monastery: true,
       fields: [{ h: ['0a', '0b', '1a', '1b', '2a', '2b', '3a', '3b'], c: [] }] },
  B: { count: 4, edges: 'FFFF', cities: [], roads: [], monastery: true,
       fields: [{ h: ['0a', '0b', '1a', '1b', '2a', '2b', '3a', '3b'], c: [] }] },
  C: { count: 1, edges: 'CCCC', cities: [[0, 1, 2, 3]], pennant: true, roads: [], fields: [] },
  D: { count: 4, edges: 'CRFR', cities: [[0]], roads: [[1, 3]], start: true,
       fields: [{ h: ['1a', '3b'], c: [0] }, { h: ['1b', '2a', '2b', '3a'], c: [] }] },
  E: { count: 5, edges: 'CFFF', cities: [[0]], roads: [],
       fields: [{ h: ['1a', '1b', '2a', '2b', '3a', '3b'], c: [0] }] },
  F: { count: 2, edges: 'FCFC', cities: [[1, 3]], pennant: true, roads: [],
       fields: [{ h: ['0a', '0b'], c: [0] }, { h: ['2a', '2b'], c: [0] }] },
  G: { count: 1, edges: 'FCFC', cities: [[1, 3]], roads: [],
       fields: [{ h: ['0a', '0b'], c: [0] }, { h: ['2a', '2b'], c: [0] }] },
  H: { count: 3, edges: 'FCFC', cities: [[1], [3]], roads: [],
       fields: [{ h: ['0a', '0b', '2a', '2b'], c: [0, 1] }] },
  I: { count: 2, edges: 'CCFF', cities: [[0], [1]], roads: [],
       fields: [{ h: ['2a', '2b', '3a', '3b'], c: [0, 1] }] },
  J: { count: 3, edges: 'CRRF', cities: [[0]], roads: [[1, 2]],
       fields: [{ h: ['1a', '2b', '3a', '3b'], c: [0] }, { h: ['1b', '2a'], c: [] }] },
  K: { count: 3, edges: 'CFRR', cities: [[0]], roads: [[2, 3]],
       fields: [{ h: ['1a', '1b', '2a', '3b'], c: [0] }, { h: ['2b', '3a'], c: [] }] },
  L: { count: 3, edges: 'CRRR', cities: [[0]], roads: [[1], [2], [3]],
       fields: [{ h: ['1a', '3b'], c: [0] }, { h: ['1b', '2a'], c: [] }, { h: ['2b', '3a'], c: [] }] },
  M: { count: 2, edges: 'CFFC', cities: [[0, 3]], pennant: true, roads: [],
       fields: [{ h: ['1a', '1b', '2a', '2b'], c: [0] }] },
  N: { count: 3, edges: 'CFFC', cities: [[0, 3]], roads: [],
       fields: [{ h: ['1a', '1b', '2a', '2b'], c: [0] }] },
  O: { count: 2, edges: 'CRRC', cities: [[0, 3]], pennant: true, roads: [[1, 2]],
       fields: [{ h: ['1a', '2b'], c: [0] }, { h: ['1b', '2a'], c: [] }] },
  P: { count: 3, edges: 'CRRC', cities: [[0, 3]], roads: [[1, 2]],
       fields: [{ h: ['1a', '2b'], c: [0] }, { h: ['1b', '2a'], c: [] }] },
  Q: { count: 1, edges: 'CCFC', cities: [[0, 1, 3]], pennant: true, roads: [],
       fields: [{ h: ['2a', '2b'], c: [0] }] },
  R: { count: 3, edges: 'CCFC', cities: [[0, 1, 3]], roads: [],
       fields: [{ h: ['2a', '2b'], c: [0] }] },
  S: { count: 2, edges: 'CCRC', cities: [[0, 1, 3]], pennant: true, roads: [[2]],
       fields: [{ h: ['2a'], c: [0] }, { h: ['2b'], c: [0] }] },
  T: { count: 1, edges: 'CCRC', cities: [[0, 1, 3]], roads: [[2]],
       fields: [{ h: ['2a'], c: [0] }, { h: ['2b'], c: [0] }] },
  U: { count: 8, edges: 'RFRF', cities: [], roads: [[0, 2]],
       fields: [{ h: ['0b', '1a', '1b', '2a'], c: [] }, { h: ['2b', '3a', '3b', '0a'], c: [] }] },
  V: { count: 9, edges: 'FFRR', cities: [], roads: [[2, 3]],
       fields: [{ h: ['0a', '0b', '1a', '1b', '2a', '3b'], c: [] }, { h: ['2b', '3a'], c: [] }] },
  W: { count: 4, edges: 'FRRR', cities: [], roads: [[1], [2], [3]],
       fields: [{ h: ['0a', '0b', '1a', '3b'], c: [] }, { h: ['1b', '2a'], c: [] }, { h: ['2b', '3a'], c: [] }] },
  X: { count: 1, edges: 'RRRR', cities: [], roads: [[0], [1], [2], [3]],
       fields: [{ h: ['0a', '3b'], c: [] }, { h: ['0b', '1a'], c: [] }, { h: ['1b', '2a'], c: [] }, { h: ['2b', '3a'], c: [] }] },
};

/** The 24 tile kinds in a fixed order. Many loops of the AI run in this order, so it decides ties. */
const TILE_IDS = Object.keys(TILES);
const START_TILE = 'D';

/** Edge type codes packed 3 bits per side into a tile's `code`: 1 = city, 2 = road, 3 = field. */
const EDGE_CODE = { C: 1, R: 2, F: 3 };

/** Rotates a half-edge name such as '2a' by `rot` quarter turns clockwise. */
function rotateHalfEdge(halfEdge, rot) {
  return String((+halfEdge[0] + rot) % 4) + halfEdge[1];
}

const rotationCache = new Map();
/**
 * The tile `id` turned `rot` quarter turns clockwise: edges by absolute side, groups with absolute side indices, and
 * `code`, the four edge types packed so that a placement test is one mask-and-compare against a cell's requirement.
 * The result is cached and shared: never change it.
 */
function rotated(id, rot) {
  const key = id + rot;
  let view = rotationCache.get(key);
  if (view) return view;
  const tile = TILES[id];
  const turn = side => (side + rot) % 4;
  const edges = [0, 1, 2, 3].map(side => tile.edges[(side - rot + 4) % 4]);
  view = {
    edges,
    code: edges.reduce((acc, e, side) => acc | (EDGE_CODE[e] << (side * 3)), 0),
    cities: tile.cities.map(group => group.map(turn)),
    roads: tile.roads.map(group => group.map(turn)),
    fields: tile.fields.map(f => ({ h: f.h.map(h => rotateHalfEdge(h, rot)), c: f.c })),
    monastery: !!tile.monastery,
    pennant: !!tile.pennant,
  };
  rotationCache.set(key, view);
  return view;
}

/** All 72 tiles as a list of kind ids, start tile included (the game takes one D out for the table). */
function fullBag() {
  const bag = [];
  for (const id of TILE_IDS) for (let i = 0; i < TILES[id].count; i++) bag.push(id);
  return bag;
}

module.exports = { TILES, TILE_IDS, START_TILE, EDGE_CODE, rotated, rotateHalfEdge, fullBag };
