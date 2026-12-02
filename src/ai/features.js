// The 45 hand-made features of a position, from one seat: the first part of the value net's input.
// Feature 6 is the hand-written evaluation itself, so the net learns a correction of the formula rather than a value
// from nothing. Everything is scaled to roughly unit size by fixed divisors.
'use strict';

const { TILES, TILE_IDS } = require('../game/tiles');
const { evaluate, completionProbability, EvalCache } = require('./evaluation');

const FEATURE_NAMES = ['bagLeft', 'boardSize', 'frontier', 'scoreDiff', 'myMeeples', 'oppMeeples', 'heuristic'];
for (const who of ['my', 'op']) {
  FEATURE_NAMES.push(
    `${who}CityN`, `${who}CityTiles`, `${who}CityPen`, `${who}CityOpen`, `${who}CityDone`,
    `${who}RoadN`, `${who}RoadTiles`, `${who}RoadOpen`, `${who}RoadDone`,
    `${who}MonN`, `${who}MonNbr`, `${who}MonDone`,
    `${who}FarmN`, `${who}FarmTiles`, `${who}FarmCityDone`, `${who}FarmCityOpen`,
    `${who}Contested`,
  );
}
FEATURE_NAMES.push('bagCityFrac', 'bagRoadFrac', 'bagMonFrac', 'deadEnds');
const FEATURE_COUNT = FEATURE_NAMES.length;   // 45

const MY_BLOCK = 7;          // index of the first per-owner feature of the side that holds the majority: me ...
const OPP_BLOCK = 24;        // ... or the opponent
const CONTESTED_OFFSET = 16; // within a block: features shared equally by both sides
// per tile kind: city edges, road edges, monastery (0 or 1), for the bag composition features
const KIND_EDGES = TILE_IDS.map(id => {
  const t = TILES[id];
  let cities = 0, roads = 0;
  for (const e of t.edges) { if (e === 'C') cities++; else if (e === 'R') roads++; }
  return [cities, roads, t.monastery ? 1 : 0];
});

/**
 * The feature vector of position `g` from seat `me`.
 * @param {number} [evaluation] evaluate(g, me) when the caller already has it (it is computed otherwise)
 * @returns {Float64Array} FEATURE_COUNT values
 */
function features(g, me, evaluation) {
  const opp = 1 - me;
  const cache = new EvalCache(me);
  const f = new Float64Array(FEATURE_COUNT);
  f[0] = g.bagTotal / 71;
  f[1] = g.board.size / 72;
  f[2] = g.frontier.size / 40;
  f[3] = (g.players[me].score - g.players[opp].score) / 30;
  f[4] = g.players[me].meeples / 7;
  f[5] = g.players[opp].meeples / 7;
  f[6] = (evaluation === undefined ? evaluate(g, me) : evaluation) / 30;

  // meeple counts per feature root, then the features summed into the block of the side holding the majority
  const byRoot = new Map();
  for (const [segKey, seat] of g.meeples) {
    const r = g.uf.find(segKey);
    let counts = byRoot.get(r);
    if (!counts) { counts = [0, 0]; byRoot.set(r, counts); }
    counts[seat]++;
  }
  let deadEnds = 0;
  for (const [rootKey, counts] of byRoot) {
    const p = g.uf.pay.get(rootKey);
    if (!p) continue;
    const mine = counts[me], theirs = counts[opp];
    if (mine === theirs) {
      f[MY_BLOCK + CONTESTED_OFFSET] += 1; f[OPP_BLOCK + CONTESTED_OFFSET] += 1;
      continue;
    }
    const b = mine > theirs ? MY_BLOCK : OPP_BLOCK;
    if (p.t === 'c') {
      f[b] += 1; f[b + 1] += p.tiles.size / 6; f[b + 2] += p.pen; f[b + 3] += p.ends.size / 3;
      if (p.open === 0) f[b + 4] += 1;
      if (p.open > 0 && completionProbability(g, p, false, cache) === 0) deadEnds++;
    } else if (p.t === 'r') {
      f[b + 5] += 1; f[b + 6] += p.tiles.size / 6; f[b + 7] += p.ends.size / 2;
      if (p.open === 0) f[b + 8] += 1;
      if (p.open > 0 && completionProbability(g, p, false, cache) === 0) deadEnds++;
    } else if (p.t === 'm') {
      f[b + 9] += 1; f[b + 10] += p.n / 8;
      if (p.n === 8) f[b + 11] += 1;
    } else if (p.t === 'f') {
      f[b + 12] += 1; f[b + 13] += p.tiles.size / 8;
      let done = 0, open = 0;
      const seen = new Set();
      for (const cityKey of p.cities) {
        const cityRoot = g.uf.find(cityKey);
        if (seen.has(cityRoot)) continue;
        seen.add(cityRoot);
        const cityPayload = g.uf.pay.get(cityRoot);
        if (cityPayload) (cityPayload.open === 0 ? done++ : open++);
      }
      f[b + 14] += done; f[b + 15] += open;
    }
  }

  // the bag's composition shapes every completion chance
  let city = 0, road = 0, monastery = 0;
  for (let i = 0; i < TILE_IDS.length; i++) {
    const n = g.bag[TILE_IDS[i]];
    if (!n) continue;
    city += n * KIND_EDGES[i][0]; road += n * KIND_EDGES[i][1];
    if (KIND_EDGES[i][2]) monastery += n;
  }
  const denom = Math.max(1, g.bagTotal);
  f[FEATURE_COUNT - 4] = city / (denom * 4);
  f[FEATURE_COUNT - 3] = road / (denom * 4);
  f[FEATURE_COUNT - 2] = monastery / denom;
  f[FEATURE_COUNT - 1] = deadEnds / 4;
  return f;
}

module.exports = { features, FEATURE_NAMES, FEATURE_COUNT };
