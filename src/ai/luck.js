// Draw tables and tile-luck helpers: what the next tile can be, and what each possible tile is worth.
//
// A "draw table" of my move m lists every tile kind the opponent can draw next that fits somewhere, weighted by its
// copies among the fitting copies, with his best reply to it and the value after that reply. Its expected value (from
// my seat) is the two-move value of m. Replies are chosen by one of two rules:
//   exact  every different legal move, each valued by the value function
//   cheap  every bare placement plus meeple options on the 4 placements the evaluation likes best, ordered by the
//          evaluation; only the top 6 are valued by the value function. This is the rule the search uses.
// Nothing here draws from a game's random stream; a finished game is valued by its exact score difference.
'use strict';

const { TILE_IDS, rotated } = require('../game/tiles');
const { mulberry32 } = require('../game/engine');
const { evaluate } = require('./evaluation');
const { enumerateMoves, applyMove } = require('./moves');

const TOP_N = 6;           // replies valued by the value function (both rules)
const CHEAP_MEEPLE = 4;    // cheap rule: meeple options on the best 4 bare placements
const PRIVATE_STREAM_SEED = 1;

const margin = (g, me) => g.players[me].score - g.players[1 - me].score;

/** The value of an afterstate from `mover`'s seat: the exact score difference when the game is over, else value(). */
function teacher(value) {
  return (after, mover) => (after.phase === 'end' ? margin(after, mover) : value(after, mover));
}

// ------------------------------------------------------------------ twins
// Two moves are twins when they leave the same position: same cell, same edge layout and the meeple on the same
// feature (a symmetric tile in two rotations, say). Only the first of a set of twins is kept.
function slotSides(rf, slot) {
  if (!slot) return '-';
  if (slot.kind === 'monastery') return 'monastery';
  if (slot.kind === 'city') return 'city:' + rf.cities[slot.idx].slice().sort().join('.');
  if (slot.kind === 'road') return 'road:' + rf.roads[slot.idx].slice().sort().join('.');
  if (slot.kind === 'field') return 'field:' + rf.fields[slot.idx].h.slice().sort().join('.');
  throw new Error('twinKey: slot kind ' + slot.kind);
}
/** A key equal for moves that leave the same position (g: the position with the tile in hand). */
function twinKey(g, mv) {
  const id = g.currentTile || mv.id;
  if (!id) throw new Error('twinKey: no tile in hand');
  const rf = rotated(id, mv.rot);
  return mv.x + ',' + mv.y + '|' + rf.code + '|' + slotSides(rf, mv.slot);
}
/** The moves with twins removed (the first of each set kept, order unchanged). */
function dedup(g, moves) {
  const seen = new Set(), out = [];
  for (const m of moves) { const k = twinKey(g, m); if (seen.has(k)) continue; seen.add(k); out.push(m); }
  return out;
}
/** A move reduced to what applyMove reads: x, y, rot and the meeple spot by kind and index. */
const bareMove = m => ({ x: m.x, y: m.y, rot: m.rot, slot: m.slot ? { kind: m.slot.kind, idx: m.slot.idx } : null });

// ------------------------------------------------------------------ replies
/** Every different move of the player with the tile in hand, ordered by the evaluation. */
function exactList(gd) {
  return dedup(gd, enumerateMoves(gd));
}
/**
 * The cheap rule's list: every bare placement scored by the evaluation of the placed (not yet scored) position, plus,
 * when the player has a meeple, each meeple spot of the 4 best placements; ordered by score, twins removed. On the last
 * tile of the game it is the exact list (farm scoring must be exact then). Entries keep the placed position in
 * `placed`, so the leaf positions of the top entries need not be rebuilt from scratch.
 */
function cheapList(gd) {
  if (gd.bagTotal === 0) return exactList(gd);
  const me = gd.cur;
  const bare = [];
  for (const p of gd.legalPlacements()) {
    const placed = gd.clone();
    placed.placeTile(p.x, p.y, p.rot);
    bare.push({ x: p.x, y: p.y, rot: p.rot, slot: null, score: evaluate(placed, me), placed });
  }
  const joint = bare.slice();
  if (gd.players[me].meeples > 0) {
    const sorted = bare.slice().sort((a, b) => b.score - a.score);
    for (const b of sorted.slice(0, CHEAP_MEEPLE)) {
      const placed = b.placed;
      for (const slot of placed.meepleSlots()) {
        // score the meeple option in place (set, evaluate, take back): no copy of the game is needed
        placed.meeples.set(slot.key, me);
        placed.players[me].meeples--;
        const score = evaluate(placed, me);
        placed.meeples.delete(slot.key);
        placed.players[me].meeples++;
        joint.push({ x: b.x, y: b.y, rot: b.rot, slot: { kind: slot.kind, idx: slot.idx }, score, placed });
      }
    }
  }
  joint.sort((a, b) => b.score - a.score);
  return dedup(gd, joint);
}
// the position after entry top[i]: its placed position with the meeple decision applied. The placed position is used
// in place when no later entry of the top list shares it (it is not needed again), else a copy.
function leafOf(top, i) {
  const c = top[i];
  let last = true;
  for (let j = i + 1; j < top.length; j++) if (top[j].placed === c.placed) { last = false; break; }
  const g2 = last ? c.placed : c.placed.clone();
  let slot = null;
  if (c.slot) slot = g2.meepleSlots().find(s => s.kind === c.slot.kind && s.idx === c.slot.idx) || null;
  g2.placeMeeple(slot);
  return g2;
}
/** The best of the first TOP_N entries by value (strict >: the earlier entry wins a tie). */
function bestOfTop(gd, list, valueOf) {
  const me = gd.cur;
  let best = null;
  const top = list.slice(0, TOP_N);
  for (let i = 0; i < top.length; i++) {
    const c = top[i];
    const after = c.placed ? leafOf(top, i) : applyMove(gd, c);
    const val = valueOf(after, me);
    if (!best || val > best.val) best = { mv: bareMove(c), val, after, end: after.phase === 'end' };
  }
  if (best) best.n = list.length;
  return best;
}
/**
 * The best reply of the player with the tile in hand in `gd` by `rule` ('cheap' or 'exact').
 * @returns {{mv: object, val: number, after: object, end: boolean, n: number}} val is from the replier's seat
 */
function replyFor(gd, rule, value) {
  return bestOfTop(gd, rule === 'cheap' ? cheapList(gd) : exactList(gd), teacher(value));
}

// ------------------------------------------------------------------ tables
/** The kinds that fit somewhere in gDraw (a position before a draw), in TILE_IDS order, with their copies. */
function fitKinds(gDraw) {
  if (gDraw.phase !== 'draw') throw new Error('fitKinds: expected a position before a draw, got ' + gDraw.phase);
  const fit = [];
  let fitCopies = 0;
  for (const id of TILE_IDS) {
    const n = gDraw.bag[id] || 0;
    if (n > 0 && gDraw.legalPlacements(id).length > 0) { fit.push({ id, n }); fitCopies += n; }
  }
  return { fit, fitCopies };
}
/**
 * Nothing left in the bag fits anywhere: the engine discards the rest and ends the game. Done on a copy with a private
 * stream (the order of the discards cannot change the result), so no game's stream is touched.
 */
function finishOver(after) {
  const c = after.clone();
  c.rng = mulberry32(PRIVATE_STREAM_SEED); c.drawRng = c.rng;
  c.draw();
  return c;
}

/**
 * The draw table of move `mv` in position `g` (tile in hand).
 * @param {function} value value(after, mover) of afterstates
 * @param {{rule?: 'cheap'|'exact', keep?: boolean}} [opts] keep: each kind also keeps the position after his reply
 * @returns {{ev: number, over: boolean, N: number, after: object, me: number, fitCopies: number,
 *   kinds: {id: string, n: number, p: number, v: number, reply: object, replyVal: number, end: boolean, nReplies: number, state?: object}[]}}
 *   ev is from my seat; when my move ends the game, or no kind fits for his draw, over is true and ev is the exact margin
 */
function drawTable(g, mv, value, opts = {}) {
  const rule = opts.rule === 'exact' ? 'exact' : 'cheap';
  if (g.phase !== 'place') throw new Error('drawTable: expected a position with a tile in hand');
  const me = g.cur;
  const after = applyMove(g, mv);
  const base = { rule, me, after, N: after.bagTotal };
  if (after.phase === 'end') return { ...base, ev: margin(after, me), over: true, fitCopies: 0, kinds: [] };
  const { fit, fitCopies } = fitKinds(after);
  if (!fit.length) return { ...base, ev: margin(finishOver(after), me), over: true, fitCopies: 0, kinds: [] };
  const valueOf = teacher(value);
  const kinds = [];
  for (const { id, n } of fit) {
    const gd = after.clone();
    const r = gd.draw(id);
    if (!r.ok) throw new Error('drawTable: draw ' + id + ' failed: ' + r.reason);
    const best = bestOfTop(gd, rule === 'cheap' ? cheapList(gd) : exactList(gd), valueOf);
    const k = { id, n, p: n / fitCopies, v: -best.val, reply: best.mv, replyVal: best.val, end: best.end, nReplies: best.n };
    if (opts.keep) k.state = best.after;
    kinds.push(k);
  }
  let ev = 0;
  for (const k of kinds) ev += k.p * k.v;   // summed in TILE_IDS order, from 0
  return { ...base, ev, over: false, fitCopies, kinds };
}

/**
 * How lucky the draw of `kindDrawn` was for the player about to draw in `gBeforeDraw`: for every kind that fits, the
 * value B of the drawer's best reply (exact rule); L = B(drawn) minus the copy-weighted mean of B, and the drawn kind's
 * rank (1 = the best kind to draw). Null when the drawn kind fits nowhere.
 */
function drawLuck(gBeforeDraw, kindDrawn, value) {
  const { fit, fitCopies } = fitKinds(gBeforeDraw);
  if (!fit.some(f => f.id === kindDrawn)) return null;
  const valueOf = teacher(value);
  const kinds = fit.map(({ id, n }) => {
    const gd = gBeforeDraw.clone();
    const r = gd.draw(id);
    if (!r.ok) throw new Error('drawLuck: draw ' + id + ' failed: ' + r.reason);
    const best = bestOfTop(gd, exactList(gd), valueOf);
    return { id, n, q: n / fitCopies, B: best.val, reply: best.mv };
  });
  const d = kinds.find(k => k.id === kindDrawn);
  let mean = 0;
  for (const k of kinds) mean += k.q * k.B;
  // written as -(-B - sum q (-B)) so that it equals, bit for bit, minus the mover's luck in an exact draw table
  let ev = 0;
  for (const k of kinds) ev += k.q * -k.B;
  const L = -(-d.B - ev);
  let rank = 1;
  for (const k of kinds) if (k.B > d.B) rank++;
  return { L, rank, nKinds: kinds.length, B: d.B, mean, kinds };
}

module.exports = { TOP_N, CHEAP_MEEPLE, margin, teacher, twinKey, dedup, bareMove, exactList, cheapList, replyFor, fitKinds,
  finishOver, drawTable, drawLuck };
