// A seeded game between two players, with the event list that replays it.
//
// Events: ['D', kind] a tile drawn, ['X', kind] a drawn tile that fit nowhere and was discarded,
// ['P', x, y, rot, meepleKind|null, meepleIndex|null] the tile placed and the meeple decision.
'use strict';

const { Game } = require('./engine');

/** The events of one draw from `g` (random, from its draw stream). */
function drawWithEvents(g) {
  const before = g.discards.length;
  g.draw();
  const events = [];
  for (let i = before; i < g.discards.length; i++) events.push(['X', g.discards[i]]);
  if (g.phase === 'place') events.push(['D', g.currentTile]);
  return events;
}
const moveEvent = mv => ['P', mv.x, mv.y, mv.rot, mv.slot ? mv.slot.kind : null, mv.slot ? mv.slot.idx : null];

/** Plays move mv (x, y, rot, slot by kind and index) on g itself. Throws when it is not legal. */
function playMove(g, mv) {
  if (!g.placeTile(mv.x, mv.y, mv.rot)) throw new Error('illegal placement ' + [mv.x, mv.y, mv.rot].join(','));
  let slot = null;
  if (mv.slot) {
    slot = g.meepleSlots().find(s => s.kind === mv.slot.kind && s.idx === mv.slot.idx) || null;
    if (!slot) throw new Error('illegal meeple spot ' + mv.slot.kind + mv.slot.idx);
  }
  if (!g.placeMeeple(slot)) throw new Error('meeple refused');
}

/** Replays an event list on a fresh game. */
function replay(events) {
  const g = new Game({ seed: 1 });   // every draw is named, so the seed is never used
  for (const e of events) {
    if (e[0] === 'D') { const r = g.draw(e[1]); if (!r.ok) throw new Error('replay: draw ' + e[1] + ': ' + r.reason); }
    else if (e[0] === 'X') { if (!g.discardFromBag(e[1])) throw new Error('replay: discard ' + e[1]); }
    else if (e[0] === 'P') playMove(g, { x: e[1], y: e[2], rot: e[3], slot: e[4] ? { kind: e[4], idx: e[5] } : null });
    else throw new Error('replay: unknown event ' + JSON.stringify(e));
  }
  // the last tiles were discarded: the draw that discarded them also ended the game
  if (g.phase === 'draw' && g.bagTotal === 0) g.draw();
  return g;
}

/**
 * Plays a game from `seed` (tile order from the game's draw stream). chooser(g, ply) returns the move for the player
 * to move; onMove(g, ply, mv) is called after each move. Stops after maxPlies moves when given.
 * @returns {{game: Game, events: Array, plies: number}}
 */
function playGame(seed, chooser, { maxPlies = Infinity, onMove } = {}) {
  const g = new Game({ seed });
  const events = [];
  let ply = 0;
  while (ply < maxPlies) {
    events.push(...drawWithEvents(g));
    if (g.phase === 'end') break;
    ply++;
    const mv = chooser(g, ply);
    playMove(g, mv);
    events.push(moveEvent(mv));
    if (onMove) onMove(g, ply, mv);
    if (g.phase === 'end') break;
  }
  return { game: g, events, plies: ply };
}

module.exports = { playGame, playMove, replay, drawWithEvents, moveEvent };
