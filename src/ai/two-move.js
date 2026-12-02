// The two-move expected-value player and the candidate pool that the four-move search starts from.
//
// Pool: every move, scored by evaluation + net correction of the position after it (V), sorted by V, twins removed,
// the first 16. Then each pool move gets its draw table (luck.js, cheap reply rule): the expectation, over the tile the
// opponent draws next, of the position after his best reply. The two-move player plays the pool move with the highest
// table value; a tie keeps the earlier move.
'use strict';

const { enumerateMoves, applyMove } = require('./moves');
const { features } = require('./features');
const { ruleFacts } = require('./facts');
const { value, netOutput, NET } = require('./value-net');
const { dedup, bareMove, drawTable } = require('./luck');

const POOL_SIZE = 16;

/**
 * Every move of the player to move with V = its evaluation score + the net's correction of the position after it,
 * sorted by V (stable: ties keep the evaluation's order).
 */
function scoredMoves(g) {
  const me = g.cur;
  const moves = enumerateMoves(g);
  const facts = new Float64Array(NET.nFacts);
  for (const mv of moves) {
    const after = applyMove(g, mv);
    const f = features(after, me);
    ruleFacts(after, me, facts);
    mv.V = mv.score + netOutput(f, facts);
  }
  moves.sort((a, b) => b.V - a.V);
  return moves;
}

/** The candidate pool of position g (tile in hand): up to 16 different moves, best V first, as bare moves. */
function candidatePool(g) {
  if (g.phase !== 'place') throw new Error('candidatePool: expected a tile in hand');
  return dedup(g, scoredMoves(g)).slice(0, POOL_SIZE).map(bareMove);
}

/** Index of the highest value; strict >, so a tie keeps the earlier index. */
function argmaxFirst(values) {
  let bi = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[bi]) bi = i;
  return bi;
}

/**
 * The two-move player's decision.
 * @returns {{move: object, pool: object[], values: number[], pick: number}|null} null when there is no legal move
 */
function twoMoveDecision(g) {
  const pool = candidatePool(g);
  if (!pool.length) return null;
  const values = pool.map(mv => drawTable(g, mv, value, { rule: 'cheap' }).ev);
  const pick = argmaxFirst(values);
  return { move: pool[pick], pool, values, pick };
}

module.exports = { POOL_SIZE, scoredMoves, candidatePool, argmaxFirst, twoMoveDecision };
