// The four-move expected-value search: the AI's move choice.
//
// "Moves" are single tile placements, alternating between the players: my move (1), the opponent's reply (2), my next
// move (3) and his next reply (4). Between them a tile is drawn, so the search averages over the draws instead of
// taking a maximum over them (expectimax). Every move inside the search is chosen by the cheap reply rule (luck.js) and
// valued by evaluation + net from the mover's seat.
//
//   1. the pool: 16 candidate moves (two-move.js), each with its draw table: the two-move value.
//   2. the leaders: the 4 pool moves with the highest two-move values.
//   3. third move (exact): for every leader, every kind he can draw and his best reply to it, every kind I can then draw
//      and my best reply: v3 = sum_k p_k * w_k, w_k = sum_j (n_j / fitCopies_k) * value of my reply j.
//   4. fourth move: from the position after each of my third-move replies, his best reply averaged over his next tile:
//      exactly over every fitting kind when 8 kinds or fewer fit, otherwise over 2 tile copies (4 when 16 tiles or fewer
//      are left) taken in a seeded random order (the sample). The seed depends only on public facts of the decision
//      (tiles on the board, both scores) and the two kinds drawn before, so every leader sees the same sample.
//   5. the pick: the leader with the highest v4; ties go to the higher v3, then the higher two-move value, then the
//      earlier pool move.
// The result is deterministic: no clock, no random stream of the game.
'use strict';

const { TILE_IDS } = require('../game/tiles');
const { mulberry32 } = require('../game/engine');
const { value } = require('./value-net');
const { margin, replyFor, fitKinds, finishOver, drawTable } = require('./luck');
const { candidatePool, argmaxFirst } = require('./two-move');

const LEADERS = 4;
const EXACT_MAX = 8;       // fourth move: at most this many fitting kinds are averaged exactly
const DRAWS = 2;           // otherwise this many tile copies are sampled ...
const DRAWS_LATE = 4;      // ... or this many when the bag holds LATE_BAG tiles or fewer
const LATE_BAG = 16;
const SEED_START = 0x4445E4;
const SAMPLE_SALT = 0;

const KIND_INDEX = new Map(TILE_IDS.map((id, i) => [id, i]));
const keyOf = m => m.x + ',' + m.y + ',' + m.rot + ',' + (m.slot ? m.slot.kind + m.slot.idx : '-');

// ------------------------------------------------------------------ the sample of the fourth move
/** The public facts of the decision that seed the sample: the same for every leader. */
function publicFacts(g) { return { placed: g.board.size, s0: g.players[0].score, s1: g.players[1].score }; }
function mix32(h, x) {
  h = Math.imul((h ^ (x >>> 0)) >>> 0, 0x9E3779B1) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x85EBCA77) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xC2B2AE3D) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
/** The 32-bit seed of the sample at node (his kind k, my kind j). */
function sampleSeed(facts, kIndex, jIndex) {
  let h = SEED_START;
  for (const x of [facts.placed, facts.s0, facts.s1, kIndex, jIndex, SAMPLE_SALT]) h = mix32(h, x | 0);
  return h;
}
/** The tile copies of `bag` (TILE_IDS order, copies in a row) shuffled by Fisher-Yates on mulberry32(seed). */
function shuffledCopies(bag, seed) {
  const copies = [];
  for (const id of TILE_IDS) { const n = bag[id] || 0; for (let i = 0; i < n; i++) copies.push(id); }
  const rng = mulberry32(seed);
  for (let i = copies.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = copies[i]; copies[i] = copies[j]; copies[j] = t; }
  return copies;
}
/** The first `count` shuffled copies whose kind fits. */
function sampledCopies(shuffled, fitSet, count) {
  const out = [];
  for (const id of shuffled) { if (fitSet.has(id)) { out.push(id); if (out.length === count) break; } }
  return out;
}

// ------------------------------------------------------------------ the fourth move
/**
 * The value u, from my seat, of position A (after my third-move reply): minus his best reply's value from his seat,
 * averaged over his next tile. kind: 'my' (my reply ended the game), 'nofit3' (no kind fits his draw), 'exact', 'sampled'.
 */
function fourthMoveNode(A, me, seed) {
  if (A.phase === 'end') return { u: margin(A, me), kind: 'my' };
  const { fit, fitCopies } = fitKinds(A);
  if (!fit.length) return { u: margin(finishOver(A), me), kind: 'nofit3' };
  const valueOfKind = new Map();
  let hisEnds = 0;
  const valueOf = id => {
    let v = valueOfKind.get(id);
    if (v === undefined) {
      const gd = A.clone();
      const r = gd.draw(id);
      if (!r.ok) throw new Error('fourthMoveNode: draw ' + id + ' failed: ' + r.reason);
      const best = replyFor(gd, 'cheap', value);
      if (best.end) hisEnds++;
      v = -best.val;
      valueOfKind.set(id, v);
    }
    return v;
  };
  if (fit.length <= EXACT_MAX) {
    let u = 0;
    for (const { id, n } of fit) u += (n / fitCopies) * valueOf(id);
    return { u, kind: 'exact', his4: hisEnds, cheap: valueOfKind.size };
  }
  const count = A.bagTotal <= LATE_BAG ? DRAWS_LATE : DRAWS;
  const shuffled = shuffledCopies(A.bag, seed);
  const taken = sampledCopies(shuffled, new Set(fit.map(f => f.id)), count);
  if (taken.length !== count) throw new Error('fourthMoveNode: sampled ' + taken.length + ' of ' + count + ' copies');
  let sum = 0;
  for (const id of taken) sum += valueOf(id);
  return { u: sum / count, kind: 'sampled', his4: hisEnds, cheap: valueOfKind.size };
}

/**
 * Third and fourth move of one leader's draw-table entry: his kind k with the position S after his reply.
 * Returns w (third-move term) and w4 (fourth-move term) of that kind, and adds to the counters.
 */
function kindTerms(S, kindId, me, facts, counters) {
  if (S.phase === 'end') { counters.ends.his++; const w = margin(S, me); return { w, w4: w }; }
  if (S.cur !== me) throw new Error('kindTerms: after his reply it is not my turn');
  const { fit, fitCopies } = fitKinds(S);
  if (!fit.length) { counters.ends.nofit2++; const w = margin(finishOver(S), me); return { w, w4: w }; }
  let w = 0, w4 = 0;
  for (const { id, n } of fit) {
    const gd = S.clone();
    const r = gd.draw(id);
    if (!r.ok) throw new Error('kindTerms: draw ' + id + ' failed: ' + r.reason);
    const best = replyFor(gd, 'cheap', value);
    if (best.end) counters.ends.my++;
    w += (n / fitCopies) * best.val;
    counters.pairs++;
    const node = fourthMoveNode(best.after, me, sampleSeed(facts, KIND_INDEX.get(kindId), KIND_INDEX.get(id)));
    if (node.kind === 'nofit3') counters.nodes.nofit3++;
    else if (node.kind !== 'my') { counters.nodes[node.kind]++; counters.cheap4 += node.cheap; counters.nodes.his4 += node.his4; }
    w4 += (n / fitCopies) * node.u;
  }
  return { w, w4 };
}

// ------------------------------------------------------------------ choices
/** The LEADERS highest values, highest first; ties: the earlier index. */
function leadersOf(values) {
  const idx = values.map((_, i) => i);
  idx.sort((a, b) => (values[b] - values[a]) || (a - b));
  return idx.slice(0, Math.min(LEADERS, idx.length));
}
/** The three-move pick: the leader with the highest v3; ties the higher two-move value, then the earlier move. */
function threeMovePick(values, leaders, v3) {
  let b = 0;
  for (let j = 1; j < leaders.length; j++) {
    const d = v3[j] - v3[b];
    if (d > 0 || (d === 0 && values[leaders[j]] > values[leaders[b]])) b = j;
  }
  return leaders[b];
}
/** The four-move pick: the highest v4; ties the higher v3, then the higher two-move value, then the earlier move. */
function fourMovePick(values, leaders, v3, v4) {
  let b = 0;
  for (let j = 1; j < leaders.length; j++) {
    const d = v4[j] - v4[b];
    if (d > 0 || (d === 0 && (v3[j] > v3[b] || (v3[j] === v3[b] && values[leaders[j]] > values[leaders[b]])))) b = j;
  }
  return leaders[b];
}

/**
 * The four-move player's decision in position g (tile in hand), with every value it computed.
 * @returns {null | {
 *   move: object, pick: number, key: string, bag: number,
 *   pool: string[], tables: {ev: number, over: boolean, overKind: string|null, kinds: {id, n, p, replyVal, end}[]}[],
 *   twoMoveValues: number[], twoMovePick: number, leaders: number[],
 *   w: number[][], v3: number[], threeMovePick: number, w4: number[][], v4: number[],
 *   counters: {pairs: number, ends: {his, nofit2, my}, nodes: {exact, sampled, nofit3, his4}, cheap4: number}
 * }} pool indices throughout; w, v3, w4, v4 by leader rank; null when there is no legal move
 */
function fourMoveDecision(g) {
  if (g.phase !== 'place') throw new Error('fourMoveDecision: expected a tile in hand');
  const me = g.cur;
  const pool = candidatePool(g);
  if (!pool.length) return null;
  const tables = pool.map(mv => drawTable(g, mv, value, { rule: 'cheap', keep: true }));
  const values = tables.map(T => T.ev);
  const leaders = leadersOf(values);
  const facts = publicFacts(g);
  const counters = { pairs: 0, ends: { his: 0, nofit2: 0, my: 0 }, nodes: { exact: 0, sampled: 0, nofit3: 0, his4: 0 }, cheap4: 0 };
  const w = [], v3 = [], w4 = [], v4 = [];
  for (const i of leaders) {
    const T = tables[i];
    const wl = [], w4l = [];
    if (T.over) { w.push(wl); w4.push(w4l); v3.push(T.ev); v4.push(T.ev); continue; }
    let s3 = 0, s4 = 0;
    for (const k of T.kinds) {
      const t = kindTerms(k.state, k.id, me, facts, counters);
      wl.push(t.w); w4l.push(t.w4);
      s3 += k.p * t.w;   // summed in the table's kind order, from 0
      s4 += k.p * t.w4;
    }
    w.push(wl); w4.push(w4l); v3.push(s3); v4.push(s4);
  }
  const pick = fourMovePick(values, leaders, v3, v4);
  return {
    move: pool[pick], pick, key: keyOf(pool[pick]), bag: g.bagTotal,
    pool: pool.map(keyOf),
    tables: tables.map(T => ({ ev: T.ev, over: T.over, overKind: T.over ? (T.N === 0 ? 'move' : 'nofit') : null,
      kinds: T.kinds.map(k => ({ id: k.id, n: k.n, p: k.p, replyVal: k.replyVal, end: k.end })) })),
    twoMoveValues: values, twoMovePick: argmaxFirst(values), leaders,
    w, v3, threeMovePick: threeMovePick(values, leaders, v3), w4, v4, counters,
  };
}

module.exports = { fourMoveDecision, leadersOf, threeMovePick, fourMovePick, publicFacts, sampleSeed, shuffledCopies, keyOf,
  LEADERS, EXACT_MAX, DRAWS, DRAWS_LATE, LATE_BAG };
