// The AI: determinism and legality of seeded self-play, and recorded four-move picks.
//
// tests/golden.json was recorded from the AI as it runs on the pages (its worker code, run on one thread):
//   selfPlay   the event list (as a sha256) and the score after the first plies of seeded games in which the two-move
//              player makes every move
//   fourMove   the four-move pick (pool index and move) and the four-move values of the leaders (64-bit patterns) in
//              positions of those games
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const golden = require('./golden.json');
const { playGame, drawWithEvents } = require('../src/game/selfplay');
const { twoMoveDecision, fourMoveDecision, candidatePool } = require('../src/ai');

const bits = v => { const b = Buffer.alloc(8); b.writeDoubleBE(v); return b.toString('hex'); };
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const twoMove = g => twoMoveDecision(g).move;

function legalIn(g, mv) {
  if (!g.legalPlacements().some(p => p.x === mv.x && p.y === mv.y && p.rot === mv.rot)) return false;
  if (!mv.slot) return true;
  const probe = g.clone();
  probe.placeTile(mv.x, mv.y, mv.rot);
  return probe.meepleSlots().some(s => s.kind === mv.slot.kind && s.idx === mv.slot.idx);
}

test('ai: seeded two-move self-play is deterministic and matches the recorded games', () => {
  for (const rec of golden.selfPlay) {
    const a = playGame(rec.seed, twoMove, { maxPlies: rec.plies });
    const b = playGame(rec.seed, twoMove, { maxPlies: rec.plies });
    assert.deepStrictEqual(a.events, b.events, 'two runs of the same seed');
    assert.strictEqual(sha256(JSON.stringify(a.events)), rec.eventsSha256, `seed ${rec.seed}: events differ from the recording`);
    assert.deepStrictEqual(a.game.players.map(p => p.score), rec.score);
  }
});

test('ai: every move of a full two-move self-play game and every pool move is legal', () => {
  const { game } = playGame(5, (g, ply) => {
    const pool = candidatePool(g);
    for (const mv of pool) assert.ok(legalIn(g, mv), `ply ${ply}: pool move ${JSON.stringify(mv)} is illegal`);
    const mv = twoMove(g);
    assert.ok(legalIn(g, mv), `ply ${ply}: chosen move is illegal`);
    return mv;
  });
  assert.strictEqual(game.phase, 'end');
});

test('ai: four-move picks and values match the recorded ones', () => {
  for (const rec of golden.fourMove) {
    const { game } = playGame(rec.seed, twoMove, { maxPlies: rec.ply - 1 });
    drawWithEvents(game);
    const d = fourMoveDecision(game);
    assert.ok(legalIn(game, d.move), 'the four-move pick is legal');
    assert.strictEqual(d.pick, rec.pick, `seed ${rec.seed} ply ${rec.ply}: pick`);
    assert.strictEqual(d.key, rec.key);
    assert.deepStrictEqual(d.v4.map(bits), rec.v4Bits, `seed ${rec.seed} ply ${rec.ply}: four-move values`);
  }
});
