// Move generation for the AI: every (placement, meeple choice) of the tile in hand, each scored by the hand-written
// evaluation of the position after it, and applying a move to a copy of a game.
'use strict';

const { evaluate } = require('./evaluation');

/**
 * Every move of the player to move (tile in hand): each legal placement without a meeple and with each free meeple
 * spot, scored by evaluate() of the resulting position (scoring resolved) from the mover's seat, best first.
 * The sort is stable, so equal scores keep the generation order (frontier order, rotation, spots in engine order).
 * @returns {{x: number, y: number, rot: number, slot: object|null, score: number}[]}
 */
function enumerateMoves(g) {
  const me = g.cur;
  const out = [];
  const canMeeple = g.players[me].meeples > 0;
  for (const p of g.legalPlacements()) {
    const placed = g.clone();
    placed.placeTile(p.x, p.y, p.rot);
    const slots = canMeeple ? placed.meepleSlots() : [];
    const bare = placed.clone();
    bare.skipMeeple();
    out.push({ x: p.x, y: p.y, rot: p.rot, slot: null, score: evaluate(bare, me) });
    for (const slot of slots) {
      const withMeeple = placed.clone();
      withMeeple.placeMeeple(slot);
      out.push({ x: p.x, y: p.y, rot: p.rot, slot, score: evaluate(withMeeple, me) });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

/** A copy of `g` after move `mv` (placement, then the meeple spot named by kind and index, or none). */
function applyMove(g, mv) {
  const g2 = g.clone();
  g2.placeTile(mv.x, mv.y, mv.rot);
  let slot = null;
  if (mv.slot) slot = g2.meepleSlots().find(s => s.kind === mv.slot.kind && s.idx === mv.slot.idx) || null;
  g2.placeMeeple(slot);
  return g2;
}

module.exports = { enumerateMoves, applyMove };
