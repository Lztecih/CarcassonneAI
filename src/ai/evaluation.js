// The hand-written evaluation of a position: the score difference now plus, for every feature that has meeples on it,
// the points it is expected to bring, plus terms for meeples in hand. Everything is from the seat of player `me`.
//
// It is the first input of the value net and the base the net corrects (value = evaluation + net output), and it
// orders the candidate moves of the cheap reply rule. The constants below are the fixed weights of the formula.
'use strict';

const { TILE_IDS, rotated } = require('../game/tiles');
const { DELTAS, OPPOSITE_SIDE } = require('../game/engine');

// completion odds of open cities and roads
const CITY_END_BASE = 0.74;          // chance that one open city end is filled eventually
const ROAD_END_BASE = 0.70;          // the same for a road end
const FILL_SATURATION = 4;           // tiles in the bag that fit an end before the end counts as easy to fill
const LATE_BAG = 10;                 // below this many tiles left, every end gets harder to fill
const TOO_FEW_TILES_FACTOR = 0.4;    // fewer tiles left than 1.5 per open end
const END_PROBABILITY_CAP = 0.93;    // no single end is ever certain
const OWN_FEATURE_BOOST = 1.12;      // the owner can work towards their own feature
const OWN_FEATURE_CAP = 0.95;
// monasteries
const MONASTERY_NEIGHBOR_P = 0.82;   // chance per missing neighbour, before the supply correction
const MONASTERY_FRONTIER_SHARE = 0.55;
const MONASTERY_EXPONENT = 0.75;
const MONASTERY_LATE_BAG = 14;
const MONASTERY_LATE_FLOOR = 0.15;
// farms
const FARM_INCOMPLETE_CITY = 0.9;    // credit for a city the farm touches that is still open, times its odds
const FARM_CONTEST_MARGIN = 0.35;    // discount of a contested farm's lead
// meeples
const MEEPLE_BASE = 0.5;             // value of a meeple coming back ...
const MEEPLE_SCALE = 1.9;            // ... plus this much, fading ...
const MEEPLE_HORIZON = 36;           // ... as the bag falls below this many tiles
const DEAD_LOCK = 0.8;               // a meeple on a feature that can never finish is lost for good
const STUCK_COST = 0.4;              // a meeple on a feature that does not finish is out for the rest of the game
const RESERVE_PENALTY = [11.0, 4.5, 1.2];   // holding 0, 1 or 2 meeples: no chance to take the next opportunity
const RESERVE_TAPER = 12;            // the reserve penalty fades over the last this many tiles
// joins: two features of the same kind facing a common empty cell may be merged by a later tile
const JOIN_SHARE = 0.5;              // weight of a merge that helps me
const JOIN_THREAT = 0.5;             // weight of a merge that hurts me
const JOIN_BASE = 0.7;               // chance per common cell, before the supply correction
const JOIN_MIN_SWING = 0.5;          // merges that change less than this are ignored

/**
 * Per-evaluation scratch: memoised fill counts and join statistics of empty cells, and a few values read many times.
 * One cache serves one evaluation of one position (the results depend on the position).
 */
class EvalCache {
  constructor(me) {
    this.me = me;                 // the seat the evaluation is for
    this.fill = new Map();        // cell key -> copies in the bag that fit the cell
    this.join = new Map();        // cell key -> cellJoinStats
    this.frontierSize = -1;
    this.bagSignature = null;
  }
}

// ------------------------------------------------------------------ how many tiles fit an empty cell
// For a packed frontier requirement: per tile kind, the mask of rotations that pass the engine's placement test, and
// the kinds with at least one. It depends only on the packed value, so one table serves every game.
const ROTATION_CODES = TILE_IDS.map(id => [0, 1, 2, 3].map(r => rotated(id, r).code));
const fitTables = new Map();
function fitRotations(packed) {
  let table = fitTables.get(packed);
  if (table) return table;
  const req = packed & 0xfff, mask = packed >> 12;
  const rots = new Uint8Array(TILE_IDS.length);
  const ids = [];
  for (let i = 0; i < TILE_IDS.length; i++) {
    let m = 0;
    for (let r = 0; r < 4; r++) if ((ROTATION_CODES[i][r] & mask) === req) m |= 1 << r;
    rots[i] = m;
    if (m) ids.push(TILE_IDS[i]);
  }
  table = { rots, ids };
  fitTables.set(packed, table);
  return table;
}

/** Copies left in the bag that can legally fill the empty cell `cellKey` ("x,y"); 0 for a cell off the frontier. */
function fittingCopies(g, cellKey, cache) {
  const hit = cache.fill.get(cellKey);
  if (hit !== undefined) return hit;
  let n = 0;
  const packed = g.frontier.get(cellKey);
  if (packed !== undefined) {
    const ids = fitRotations(packed).ids;
    for (let i = 0; i < ids.length; i++) {
      const c = g.bag[ids[i]];
      if (c) n += c;
    }
  }
  cache.fill.set(cellKey, n);
  return n;
}

// ------------------------------------------------------------------ completion odds
/**
 * Chance that an open city or road (payload of its root) is finished before the bag runs out: the product over its
 * open ends of the chance that each end is filled, which grows with the copies in the bag that fit the end.
 */
function completionProbability(g, payload, isMine, cache) {
  const base = payload.t === 'c' ? CITY_END_BASE : ROAD_END_BASE;
  const nEnds = payload.ends.size;
  if (nEnds === 0) return 1;
  let p = 1;
  for (const cellKey of payload.ends) {
    const fills = fittingCopies(g, cellKey, cache);
    if (fills === 0) return 0;   // a dead end: the feature can never be finished
    let pEnd = base * Math.min(1, fills / FILL_SATURATION);
    if (g.bagTotal < LATE_BAG) pEnd *= g.bagTotal / LATE_BAG;
    if (g.bagTotal < nEnds * 1.5) pEnd *= TOO_FEW_TILES_FACTOR;
    p *= Math.min(END_PROBABILITY_CAP, pEnd);
  }
  if (isMine) p = Math.min(OWN_FEATURE_CAP, p * OWN_FEATURE_BOOST);
  return p;
}

/**
 * Chance that a monastery gets all eight neighbours. Tiles spread over the whole frontier, so the supply that matters is
 * the bag relative to the size of the frontier; a neighbour cell that no tile in the bag fits makes it impossible.
 */
function monasteryProbability(g, payload, cache) {
  const missing = 8 - payload.n;
  if (cache.frontierSize < 0) cache.frontierSize = g.frontier.size;
  const supply = g.bagTotal / Math.max(1, cache.frontierSize * MONASTERY_FRONTIER_SHARE);
  let p = Math.pow(MONASTERY_NEIGHBOR_P * Math.min(1, supply), missing * MONASTERY_EXPONENT);
  if (g.bagTotal < missing) p = 0;
  else if (g.bagTotal < MONASTERY_LATE_BAG) p *= Math.max(MONASTERY_LATE_FLOOR, g.bagTotal / MONASTERY_LATE_BAG);
  // a dead neighbour: only empty cells that already touch the board (frontier cells) can be checked
  for (let dy = -1; dy <= 1 && p > 0; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const cellKey = (payload.x + dx) + ',' + (payload.y + dy);
    if (!g.frontier.has(cellKey)) continue;   // occupied, or not yet beside any tile
    if (fittingCopies(g, cellKey, cache) === 0) { p = 0; break; }
  }
  return p;
}

// ------------------------------------------------------------------ expected points of features
function meepleValue(g) {
  return MEEPLE_BASE + MEEPLE_SCALE * Math.min(1, g.bagTotal / MEEPLE_HORIZON);
}

/** Expected final points of a city, road or monastery for its owner, the returning meeple included. */
function featureValue(g, payload, isMine, cache) {
  const mv = meepleValue(g);
  if (payload.t === 'c') {
    const n = payload.tiles.size, pen = payload.pen;
    if (payload.open === 0) return 2 * n + 2 * pen + mv;   // finished, not yet scored
    const p = completionProbability(g, payload, isMine, cache);
    if (p === 0) return n + pen - DEAD_LOCK * mv;
    return p * (2 * n + 2 * pen + mv) + (1 - p) * (n + pen - STUCK_COST * mv);
  }
  if (payload.t === 'r') {
    const n = payload.tiles.size;
    if (payload.open === 0) return n + mv;
    const p = completionProbability(g, payload, isMine, cache);
    if (p === 0) return n - DEAD_LOCK * mv;
    return n + p * mv - (1 - p) * STUCK_COST * mv;
  }
  if (payload.t === 'm') {
    if (payload.n === 8) return 9 + mv;
    const p = monasteryProbability(g, payload, cache);
    return p * (9 + mv) + (1 - p) * (1 + payload.n - STUCK_COST * mv);
  }
  return 0;
}

/** Expected points of a farm: 3 per finished city it touches, plus credit for open cities by their odds. */
function farmValue(g, payload, cache) {
  let completed = 0, incomplete = 0;
  const seen = new Set();
  for (const cityKey of payload.cities) {
    const cityRoot = g.uf.find(cityKey);
    if (seen.has(cityRoot)) continue;
    seen.add(cityRoot);
    const cityPayload = g.uf.pay.get(cityRoot);
    if (!cityPayload) continue;
    if (cityPayload.open === 0) completed++;
    else incomplete += completionProbability(g, cityPayload, false, cache);
  }
  return 3 * completed + FARM_INCOMPLETE_CITY * incomplete;
}

// ------------------------------------------------------------------ joins of meepled features
// Join statistics of an empty cell are kept across evaluations: they depend only on the cell's requirement, the roots
// beside it and the bag, which together form the key. Emptied whole when full (that changes no result).
const joinStatsCache = new Map();
const JOIN_STATS_CACHE_MAX = 2000;

/**
 * For an empty cell: how many copies in the bag fit it ("fits"), and for each pair of feature roots beside it, how many
 * copies would join that pair in at least one fitting rotation ("joins": pair key "a|b" -> copies).
 */
function cellJoinStats(g, cellKey, cache) {
  const hit = cache.join.get(cellKey);
  if (hit) return hit;
  const c = cellKey.indexOf(',');
  const x = +cellKey.slice(0, c), y = +cellKey.slice(c + 1);
  const cityAt = [null, null, null, null];   // root of the city beside side s
  const roadAt = [null, null, null, null];   // root of the road beside side s
  const fieldAt = {};                        // 'sa' / 'sb' -> root of the field across that half-edge
  for (let s = 0; s < 4; s++) {
    const nx = x + DELTAS[s][0], ny = y + DELTAS[s][1];
    const nb = g.tileAt(nx, ny);
    if (!nb) continue;
    const nk = nx + ',' + ny;
    const nrf = rotated(nb.id, nb.rot);
    const os = OPPOSITE_SIDE[s];
    if (nrf.edges[os] === 'C') {
      const ni = nrf.cities.findIndex(group => group.includes(os));
      cityAt[s] = g.uf.find(`c|${nk}|${ni}`);
    } else {
      if (nrf.edges[os] === 'R') {
        const ni = nrf.roads.findIndex(group => group.includes(os));
        roadAt[s] = g.uf.find(`r|${nk}|${ni}`);
      }
      for (const h of ['a', 'b']) {
        const theirHalf = os + (h === 'a' ? 'b' : 'a');
        const ni = nrf.fields.findIndex(f => f.h.includes(theirHalf));
        if (ni >= 0) fieldAt[s + h] = g.uf.find(`f|${nk}|${ni}`);
      }
    }
  }
  const packed = g.frontier.get(cellKey);
  if (cache.bagSignature === null) {
    let b = '';
    for (let i = 0; i < TILE_IDS.length; i++) b += (g.bag[TILE_IDS[i]] | 0) + ',';
    cache.bagSignature = b;
  }
  let key = packed === undefined ? 'u' : '' + packed;
  for (let s = 0; s < 4; s++) key += ';' + (cityAt[s] || '') + ';' + (roadAt[s] || '') + ';' + (fieldAt[s + 'a'] || '') + ';' + (fieldAt[s + 'b'] || '');
  key += ';' + cache.bagSignature;
  const cached = joinStatsCache.get(key);
  if (cached !== undefined) { cache.join.set(cellKey, cached); return cached; }

  const stats = { fits: 0, joins: new Map() };
  const rotationMasks = packed === undefined ? null : fitRotations(packed).rots;
  const addPairs = (roots, set) => {
    for (let a = 0; a < roots.length; a++) for (let b = a + 1; b < roots.length; b++) {
      if (roots[a] === roots[b]) continue;
      set.add(roots[a] < roots[b] ? roots[a] + '|' + roots[b] : roots[b] + '|' + roots[a]);
    }
  };
  for (let ti = 0; ti < TILE_IDS.length; ti++) {
    const id = TILE_IDS[ti];
    const copies = g.bag[id];
    if (!copies) continue;
    let fitsAny = false;
    const joined = new Set();
    const m = rotationMasks === null ? 0 : rotationMasks[ti];
    for (let r = 0; r < 4; r++) {
      if (!(m & (1 << r))) continue;
      fitsAny = true;
      const rf = rotated(id, r);
      for (const group of rf.cities) {
        const roots = [];
        for (const e of group) if (cityAt[e]) roots.push(cityAt[e]);
        if (roots.length > 1) addPairs(roots, joined);
      }
      for (const group of rf.roads) {
        const roots = [];
        for (const e of group) if (roadAt[e]) roots.push(roadAt[e]);
        if (roots.length > 1) addPairs(roots, joined);
      }
      for (const f of rf.fields) {
        const roots = [];
        for (const h of f.h) { const root = fieldAt[h]; if (root) roots.push(root); }
        if (roots.length > 1) addPairs(roots, joined);
      }
    }
    if (!fitsAny) continue;
    stats.fits += copies;
    for (const pairKey of joined) stats.joins.set(pairKey, (stats.joins.get(pairKey) || 0) + copies);
  }
  if (joinStatsCache.size >= JOIN_STATS_CACHE_MAX) joinStatsCache.clear();
  joinStatsCache.set(key, stats);
  cache.join.set(cellKey, stats);
  return stats;
}

const sign = n => (n > 0 ? 1 : n < 0 ? -1 : 0);

/**
 * Expected swing from pairs of meepled features of the same kind that a later tile may merge through a common empty
 * cell: merging changes who has the majority, so it can win or lose a whole feature. Positive is good for `me`.
 * @param joinRoots [root, payload, meeple counts by seat] of every candidate feature
 * @param values root -> expected points of the feature (as priced above)
 */
function joinTerms(g, me, joinRoots, values, cache) {
  const opp = 1 - me;
  let v = 0;
  for (let i = 0; i < joinRoots.length; i++) {
    const [ra, pa, ca] = joinRoots[i];
    for (let j = i + 1; j < joinRoots.length; j++) {
      const [rb, pb, cb] = joinRoots[j];
      if (pa.t !== pb.t) continue;
      const sA = sign(ca[me] - ca[opp]), sB = sign(cb[me] - cb[opp]);
      const sAB = sign(ca[me] + cb[me] - ca[opp] - cb[opp]);
      if (sA === sAB && sB === sAB) continue;   // joining changes no majority
      const evA = values.get(ra) || 0, evB = values.get(rb) || 0;
      const delta = sAB * (evA + evB) - sA * evA - sB * evB;
      if (delta > -JOIN_MIN_SWING && delta < JOIN_MIN_SWING) continue;
      const small = pa.ends.size <= pb.ends.size ? pa : pb, big = small === pa ? pb : pa;
      const pairKey = ra < rb ? ra + '|' + rb : rb + '|' + ra;
      let pMiss = 1;
      for (const cellKey of small.ends) {
        if (!big.ends.has(cellKey)) continue;
        const stats = cellJoinStats(g, cellKey, cache);
        const joiners = stats.joins.get(pairKey);
        if (!joiners) continue;
        let pCell = JOIN_BASE * Math.min(1, joiners / FILL_SATURATION);
        if (g.bagTotal < LATE_BAG) pCell *= g.bagTotal / LATE_BAG;
        pMiss *= 1 - Math.min(END_PROBABILITY_CAP, pCell);
      }
      const pJoin = 1 - pMiss;
      if (pJoin <= 0) continue;   // no tile in the bag can ever join them
      v += (delta > 0 ? JOIN_SHARE : JOIN_THREAT) * pJoin * delta;
    }
  }
  return v;
}

// ------------------------------------------------------------------ the evaluation
/**
 * The evaluation of position `g` from seat `me`, in points (my expected final score minus the opponent's).
 * A finished game is its exact score difference.
 * @param {import('../game/engine').Game} g
 * @param {number} me
 * @returns {number}
 */
function evaluate(g, me) {
  const opp = 1 - me;
  let v = g.players[me].score - g.players[opp].score;
  if (g.phase === 'end') return v;

  const cache = new EvalCache(me);
  // meeple counts per feature root, in the order the meeples were placed
  const byRoot = new Map();
  for (const [segKey, seat] of g.meeples) {
    const r = g.uf.find(segKey);
    let counts = byRoot.get(r);
    if (!counts) { counts = [0, 0]; byRoot.set(r, counts); }
    counts[seat]++;
  }

  const values = new Map();
  const joinRoots = [];
  for (const [rootKey, counts] of byRoot) {
    const payload = g.uf.pay.get(rootKey);
    if (!payload) continue;
    const mine = counts[me], theirs = counts[opp];
    let ev;
    if (payload.t === 'f') {
      ev = farmValue(g, payload, cache);
      if (payload.ends.size) { values.set(rootKey, ev); joinRoots.push([rootKey, payload, counts]); }
      // a contested farm: the lead can still flip, so it is discounted (a tie scores for both: worth nothing)
      if (mine > theirs) v += ev - (theirs > 0 ? FARM_CONTEST_MARGIN * ev / (mine - theirs + 1) : 0);
      else if (theirs > mine) v -= ev - (mine > 0 ? FARM_CONTEST_MARGIN * ev / (theirs - mine + 1) : 0);
      continue;
    }
    // a tie scores for both sides: worth nothing either way
    if (mine >= theirs) {
      ev = featureValue(g, payload, true, cache);
      if (mine > theirs) v += ev;
    }
    if (theirs >= mine) {
      ev = featureValue(g, payload, false, cache);
      if (theirs > mine) v -= ev;
    }
    if (payload.open > 0 && (payload.t === 'c' || payload.t === 'r')) {
      values.set(rootKey, ev); joinRoots.push([rootKey, payload, counts]);
    }
  }
  if (joinRoots.length > 1) v += joinTerms(g, me, joinRoots, values, cache);

  // meeples in hand: each is worth a future return; holding none, one or two is penalised, fading late
  const mv = meepleValue(g);
  v += mv * (g.players[me].meeples - g.players[opp].meeples);
  const taper = Math.min(1, g.bagTotal / RESERVE_TAPER);
  const reservePenalty = n => (n < RESERVE_PENALTY.length ? RESERVE_PENALTY[n] : 0);
  v -= taper * reservePenalty(g.players[me].meeples);
  v += taper * reservePenalty(g.players[opp].meeples);
  return v;
}

module.exports = { evaluate, completionProbability, EvalCache, fittingCopies };
