// Rule facts about merges of meepled features (families CJOIN, RJOIN and FARM).
//
// Two features of the same kind that both have meeples and face a common empty cell can be merged by a later tile in
// that cell, which changes who holds the majority. For every such pair the facts count the copies in the bag that would
// join them ("joiners") and, at the pair's main cell, the copies that fit there without joining ("cutters"), and turn
// them into chances: that a side draws a joiner, that the other side draws a cutter, who draws first.
//
// The facts are computed on an afterstate (tile laid, meeple placed, scoring done) from the view of player `me`.
'use strict';

const {
  KIND_COUNT, KIND_INDEX, DELTA_X, DELTA_Y, OPPOSITE_SIDE, GEOMETRY, ROTATIONS_OK, constraintOf, cellXY, compareCells, sign,
} = require('./geometry');
const { hitAtLeastOnce, race } = require('./chances');

const isUnfinished = p => (p.t === 'f' ? true : p.t === 'm' ? p.n < 8 : p.open > 0);

/**
 * What the join facts read about one afterstate, with per-call caches. `feats` / `featList` are the meepled features
 * (root -> { root, p (payload), cnt (meeples by seat), seg (first meeple's segment), segs (by seat), ord }) in the order of
 * their first meeple in g.meeples.
 */
class FactsContext {
  constructor(g, bag, bagMask, rootCache, feats, featList) {
    this.g = g;
    this.B = g.bagTotal;
    this.cur = g.cur;
    this.bag = bag;               // Int32Array: copies per kind
    this.bagMask = bagMask;       // kinds with at least one copy
    this.countCache = new Map();
    this.neighbourCache = new Map();
    this.rootCache = rootCache;
    this.farmCityCache = new Map();
    this.feats = feats;
    this.featList = featList;
  }
  find(key) { let r = this.rootCache.get(key); if (r === undefined) { r = this.g.uf.find(key); this.rootCache.set(key, r); } return r; }
  pay(root) { return this.g.uf.pay.get(root); }
  /** Copies in the bag of the kinds in `mask`. */
  cnt(mask) {
    let n = this.countCache.get(mask);
    if (n === undefined) { n = 0; for (let t = 0, m = mask & this.bagMask; m; t++, m >>>= 1) if (m & 1) n += this.bag[t]; this.countCache.set(mask, n); }
    return n;
  }
  consAt(k) { const p = this.g.frontier.get(k); return p === undefined ? -1 : constraintOf(p); }
  /** How many of the remaining draws player `seat` makes. */
  draws(seat) { return seat === this.cur ? Math.ceil(this.B / 2) : Math.floor(this.B / 2); }
  /** The feature roots beside an empty cell: per side (city, road) and per half-edge (field). */
  nb(k) {
    let o = this.neighbourCache.get(k);
    if (o) return o;
    const [x, y] = cellXY(k), g = this.g;
    o = { k, x, y, keys: [], has: [false, false, false, false], city: [null, null, null, null], road: [null, null, null, null],
      field: [null, null, null, null, null, null, null, null], n: 0 };
    for (let s = 0; s < 4; s++) {
      const nk = (x + DELTA_X[s]) + ',' + (y + DELTA_Y[s]);
      o.keys.push(nk);
      const nb = g.board.get(nk);
      if (!nb) continue;
      o.has[s] = true; o.n++;
      const ng = GEOMETRY[KIND_INDEX[nb.id] * 4 + nb.rot], os = OPPOSITE_SIDE[s];
      if (ng.cSide[os] >= 0) o.city[s] = this.find(`c|${nk}|${ng.cSide[os]}`);
      if (ng.rSide[os] >= 0) o.road[s] = this.find(`r|${nk}|${ng.rSide[os]}`);
      for (let h = 0; h < 2; h++) { const fi = ng.fHalf[2 * os + 1 - h]; if (fi >= 0) o.field[2 * s + h] = this.find(`f|${nk}|${fi}`); }
    }
    this.neighbourCache.set(k, o);
    return o;
  }
  /** The finished and unfinished city roots a farm touches. */
  farmCities(root) {
    let o = this.farmCityCache.get(root);
    if (o) return o;
    const fin = new Set(), unf = new Set();
    for (const ck of this.pay(root).cities) { const cr = this.find(ck), cp = this.pay(cr); if (cp) (cp.open === 0 ? fin : unf).add(cr); }
    o = { fin, unf };
    this.farmCityCache.set(root, o);
    return o;
  }
}

// the roots on each side (city, road: 4) or half-edge (field: 8) of the empty cell e
function sideRoots(ctx, e, kind) {
  const nb = ctx.nb(e), out = kind === 'f' ? [null, null, null, null, null, null, null, null] : [null, null, null, null];
  for (let s = 0; s < 4; s++) {
    if (!nb.has[s]) continue;
    if (kind === 'f') { for (let h = 0; h < 2; h++) { const rt = nb.field[2 * s + h]; if (rt) out[2 * s + h] = rt; } }
    else { const rt = kind === 'c' ? nb.city[s] : nb.road[s]; if (rt) out[s] = rt; }
  }
  return out;
}

// does a tile of geometry `geo`, laid on a cell whose neighbours show `ids`, put features aId and bId into one?
const linkParent = [0, 1, 2, 3], seenIds = [], seenSegs = [];
function tileJoins(geo, ids, kind, aId, bId) {
  const segOf = kind === 'c' ? geo.cSide : kind === 'r' ? geo.rSide : geo.fHalf, n = ids.length;
  linkParent[0] = 0; linkParent[1] = 1; linkParent[2] = 2; linkParent[3] = 3; seenIds.length = 0; seenSegs.length = 0;
  const find = i => { while (linkParent[i] !== i) i = linkParent[i]; return i; };
  for (let i = 0; i < n; i++) {
    const id = ids[i], si = segOf[i];
    if (id === null || si < 0) continue;
    const j = seenIds.indexOf(id);
    if (j >= 0) { const a = find(si), b = find(seenSegs[j]); if (a !== b) linkParent[Math.max(a, b)] = Math.min(a, b); }
    else { seenIds.push(id); seenSegs.push(si); }
  }
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) {
    const id = ids[i], si = segOf[i];
    if (si < 0) continue;
    if (id === aId) ma |= 1 << find(si); else if (id === bId) mb |= 1 << find(si);
  }
  return (ma & mb) !== 0;
}

// The answer at one cell depends only on its constraint and on which sides show A, B or another feature, so it is kept
// for the whole run as two masks over all kinds (the bag is applied afterwards).
const joinCellCache = new Map();
/**
 * Per common empty cell of features aId and bId: the kinds (bag masks) with a legal rotation that joins them (J) and
 * with one that fits without joining (N).
 */
function joinCells(ctx, kind, aId, bId) {
  const eA = ctx.pay(aId).ends, eB = ctx.pay(bId).ends;
  const small = eA.size <= eB.size ? eA : eB, big = small === eA ? eB : eA, out = [];
  const avail = ctx.bagMask;
  for (const e of small) {
    if (!big.has(e)) continue;
    const c = ctx.consAt(e);
    if (c < 0) continue;
    const ids = sideRoots(ctx, e, kind);
    let key = kind + c, others = null;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (id === null) key += '.';
      else if (id === aId) key += 'a';
      else if (id === bId) key += 'b';
      else { if (!others) others = []; let j = others.indexOf(id); if (j < 0) { j = others.length; others.push(id); } key += j; }
    }
    let masks = joinCellCache.get(key);
    if (!masks) {
      let J = 0, N = 0;
      for (let t = 0; t < KIND_COUNT; t++) {
        const rots = ROTATIONS_OK[c * KIND_COUNT + t];
        if (!rots) continue;
        for (let r = 0; r < 4; r++) if ((rots >> r) & 1) { if (tileJoins(GEOMETRY[t * 4 + r], ids, kind, aId, bId)) J |= 1 << t; else N |= 1 << t; }
      }
      masks = [J, N];
      joinCellCache.set(key, masks);
    }
    out.push({ e, J: masks[0] & avail, N: masks[1] & avail });
  }
  return out;
}

/**
 * The race between player `pa` wanting kinds A and the other player wanting kinds Bm.
 * Returns { a, b }: the chance that pa (or the other) draws a wanted copy first.
 */
function raceFor(ctx, pa, A, Bm) {
  const both = ctx.cnt(A & Bm), oa = ctx.cnt(A & ~Bm), ob = ctx.cnt(Bm & ~A);
  const r = ctx.cur === pa ? race(oa, ob, both, ctx.B, ctx.B) : race(ob, oa, both, ctx.B, ctx.B);
  return ctx.cur === pa ? { a: r.p1, b: r.p2 } : { a: r.p2, b: r.p1 };
}

function unionSize(a, b) { let n = a.size; for (const x of b) if (!a.has(x)) n++; return n; }

// what a merge of feature entries A and B would change for `view`, or null when no majority changes.
// [points, unfinished-city count] (the second is used by farms only).
function mergeSwing(ctx, kind, A, B, view) {
  const o = 1 - view, cA = A.cnt, cB = B.cnt;
  const sA = sign(cA[view] - cA[o]), sB = sign(cB[view] - cB[o]), sAB = sign(cA[view] + cB[view] - cA[o] - cB[o]);
  if (sA === sAB && sB === sAB) return null;
  if (kind === 'f') {
    const a = ctx.farmCities(A.root), b = ctx.farmCities(B.root);
    return [3 * (sAB * unionSize(a.fin, b.fin) - sA * a.fin.size - sB * b.fin.size), sAB * unionSize(a.unf, b.unf) - sA * a.unf.size - sB * b.unf.size];
  }
  const v = p => p.tiles.size + (kind === 'c' ? (p.pen || 0) : 0);
  return [sAB * (v(A.p) + v(B.p)) - sA * v(A.p) - sB * v(B.p), 0];
}

// tie rules: fewer cutter copies first, then fewer copies that both join and cut
const fewerCutters = (P, t) => P.cutK < t.cutK || (P.cutK === t.cutK && P.both < t.both);
const sameCutters = (P, t) => P.cutK === t.cutK && P.both === t.both;

/** Every meepled pair of kind `kind` whose merge would change a majority and that some bag tile can join. */
function joinablePairs(ctx, me, kind) {
  const out = [];
  const fs = ctx.featList.filter(f => f.p.t === kind && isUnfinished(f.p)).sort((a, b) => (a.root < b.root ? -1 : 1));
  for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) {
    const a = fs[i], b = fs[j], d = mergeSwing(ctx, kind, a, b, me);
    if (!d || (!d[0] && !d[1])) continue;
    const cells = joinCells(ctx, kind, a.root, b.root);
    let joinMask = 0;
    for (const c of cells) joinMask |= c.J;
    if (!joinMask) continue;
    // the main cell: most joiner copies; ties by fewer cutters, then fewer copies that both join and cut, then x, y
    let e = null, ew = -1, ec = 0, eb = 0;
    for (const c of cells.filter(c => c.J).sort((x, y) => compareCells(x.e, y.e))) {
      const w = ctx.cnt(c.J), cu = ctx.cnt(c.N), bo = ctx.cnt(c.N & joinMask);
      if (e === null || w > ew || (w === ew && (cu < ec || (cu === ec && bo < eb)))) { e = c; ew = w; ec = cu; eb = bo; }
    }
    out.push({ key: a.root + '#' + b.root, d, joinT: joinMask, cutT: e.N, joinK: ctx.cnt(joinMask), cutK: ctx.cnt(e.N), both: ctx.cnt(e.N & joinMask), cell: e.e });
  }
  return out;
}

/**
 * CJOIN (kind 'c') or RJOIN (kind 'r'): 18 facts into o[0..17]. Sums over pairs good (pos) and bad (neg) for `me`: the
 * next-draw chance times the swing, the chance over the gainer's remaining draws times the swing, the swing; then the
 * largest pair of each sign: swing, joiner and cutter copies, the two chances and who draws first.
 */
function joinFacts(ctx, me, kind, o) {
  for (let i = 0; i < 18; i++) o[i] = 0;
  const g = ctx.g, B = ctx.B, opp = 1 - me;
  if (g.phase === 'end' || !B) return o;
  const top = { pos: null, neg: null };
  for (const P of joinablePairs(ctx, me, kind)) {
    const d = P.d[0], pos = d > 0, gainer = pos ? me : opp;
    o[pos ? 0 : 1] += P.joinK / B * d; o[pos ? 2 : 3] += hitAtLeastOnce(P.joinK, B, ctx.draws(gainer)) * d; o[pos ? 4 : 5] += d;
    const s = pos ? 'pos' : 'neg', t = top[s];
    if (!t || Math.abs(d) > Math.abs(t.d[0]) || (Math.abs(d) === Math.abs(t.d[0]) && (P.joinK > t.joinK ||
      (P.joinK === t.joinK && (fewerCutters(P, t) || (sameCutters(P, t) && P.key < t.key)))))) top[s] = P;
  }
  if (top.pos) {
    const P = top.pos, r = raceFor(ctx, me, P.joinT, P.cutT);
    o[6] = P.d[0]; o[7] = P.joinK; o[8] = P.cutK; o[9] = hitAtLeastOnce(P.joinK, B, ctx.draws(me)); o[10] = hitAtLeastOnce(P.cutK, B, ctx.draws(opp)); o[11] = r.a;
  }
  if (top.neg) {
    const P = top.neg, r = raceFor(ctx, opp, P.joinT, P.cutT);
    o[12] = P.d[0]; o[13] = P.joinK; o[14] = P.cutK; o[15] = hitAtLeastOnce(P.joinK, B, ctx.draws(opp)); o[16] = hitAtLeastOnce(P.cutK, B, ctx.draws(me)); o[17] = r.a;
  }
  return o;
}

/**
 * FARM: 20 facts into o[0..19]: the largest good and bad farm merge for `me` (finished and open city swing, joiner and
 * cutter copies, chances, who first), then the richest farm nobody stands on and the race to claim it.
 */
function farmFacts(ctx, me, o) {
  for (let i = 0; i < 20; i++) o[i] = 0;
  const g = ctx.g, B = ctx.B, opp = 1 - me;
  if (g.phase === 'end' || !B) return o;
  const top = { pos: null, neg: null };
  const better = (P, t) => !t || Math.abs(P.d[0]) > Math.abs(t.d[0]) || (Math.abs(P.d[0]) === Math.abs(t.d[0]) && (Math.abs(P.d[1]) > Math.abs(t.d[1]) ||
    (Math.abs(P.d[1]) === Math.abs(t.d[1]) && (P.joinK > t.joinK || (P.joinK === t.joinK && (fewerCutters(P, t) || (sameCutters(P, t) && P.key < t.key)))))));
  for (const P of joinablePairs(ctx, me, 'f')) { const s = (P.d[0] || P.d[1]) > 0 ? 'pos' : 'neg'; if (better(P, top[s])) top[s] = P; }
  if (top.pos) {
    const P = top.pos, r = raceFor(ctx, me, P.joinT, P.cutT);
    o[0] = P.d[0]; o[1] = P.d[1]; o[2] = P.joinK; o[3] = P.cutK; o[4] = hitAtLeastOnce(P.joinK, B, ctx.draws(me)); o[5] = hitAtLeastOnce(P.cutK, B, ctx.draws(opp)); o[6] = r.a;
  }
  if (top.neg) {
    const P = top.neg, r = raceFor(ctx, opp, P.joinT, P.cutT);
    o[7] = P.d[0]; o[8] = P.d[1]; o[9] = P.joinK; o[10] = P.cutK; o[11] = hitAtLeastOnce(P.joinK, B, ctx.draws(opp)); o[12] = hitAtLeastOnce(P.cutK, B, ctx.draws(me)); o[13] = r.a;
  }
  // The richest farm nobody stands on: most finished cities, then most open ones; farms tied on both are told apart by
  // more claiming copies (a tile on one of its ends that extends it), then by root key.
  const claimMask = root => {
    let claim = 0;
    for (const z of ctx.pay(root).ends) {
      const c = ctx.consAt(z);
      if (c < 0) continue;
      const nb = ctx.nb(z);
      for (let t = 0; t < KIND_COUNT; t++) {
        if (!ctx.bag[t] || ((claim >> t) & 1)) continue;
        const rots = ROTATIONS_OK[c * KIND_COUNT + t];
        for (let r = 0; r < 4 && !((claim >> t) & 1); r++) if ((rots >> r) & 1) {
          const gm = GEOMETRY[t * 4 + r];
          for (let hi = 0; hi < 8; hi++) if (gm.fHalf[hi] >= 0 && nb.field[hi] === root) { claim |= 1 << t; break; }
        }
      }
    }
    return claim;
  };
  let best = null;
  for (const [r, p] of g.uf.pay) {
    if (p.t !== 'f' || ctx.feats.has(r)) continue;
    if (p.cities.size === 0) continue;
    const c = ctx.farmCities(r);
    if (!c.fin.size && !c.unf.size) continue;
    const cand = { r, c, claim: null };
    if (!best || c.fin.size > best.c.fin.size || (c.fin.size === best.c.fin.size && c.unf.size > best.c.unf.size)) { best = cand; continue; }
    if (c.fin.size !== best.c.fin.size || c.unf.size !== best.c.unf.size) continue;
    if (best.claim === null) best.claim = claimMask(best.r);
    cand.claim = claimMask(r);
    const kc = ctx.cnt(cand.claim), kb = ctx.cnt(best.claim);
    if (kc > kb || (kc === kb && r < best.r)) best = cand;
  }
  if (best) {
    const claim = best.claim === null ? claimMask(best.r) : best.claim;
    const K = ctx.cnt(claim), r = raceFor(ctx, opp, claim, claim);
    o[14] = 3 * best.c.fin.size; o[15] = best.c.unf.size; o[16] = K; o[17] = hitAtLeastOnce(K, B, ctx.draws(opp)); o[18] = hitAtLeastOnce(K, B, ctx.draws(me)); o[19] = r.a;
  }
  return o;
}

module.exports = { FactsContext, joinFacts, farmFacts, isUnfinished };
