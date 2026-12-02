// Rules engine: invariants and legality in seeded random games, and replay of a game from its events.
'use strict';

const assert = require('assert');
const { Game, mulberry32 } = require('../src/game/engine');
const { playGame, replay } = require('../src/game/selfplay');
const { TILE_IDS, TILES } = require('../src/game/tiles');

const TOTAL_TILES = TILE_IDS.reduce((n, id) => n + TILES[id].count, 0);

function checkInvariants(g, before) {
  const onBoard = [0, 0];
  for (const seat of g.meeples.values()) onBoard[seat]++;
  for (let s = 0; s < 2; s++) {
    assert.strictEqual(g.players[s].meeples + onBoard[s], 7, 'meeples in hand plus on the board');
    assert.ok(g.players[s].score >= before[s], 'scores never fall');
  }
  assert.strictEqual(Object.values(g.bag).reduce((a, b) => a + b, 0), g.bagTotal, 'bag total');
  assert.strictEqual(g.board.size + g.bagTotal + g.discards.length + (g.currentTile ? 1 : 0), TOTAL_TILES, 'every tile accounted for');
  for (const k of g.frontier.keys()) assert.ok(!g.board.has(k), 'frontier cells are empty');
}

test('engine: 20 seeded random games keep the invariants and play only legal moves', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const pick = mulberry32(seed + 777);
    const randomMove = g => {
      const legal = g.legalPlacements();
      assert.ok(legal.length > 0, 'a drawn tile always has a placement');
      const p = legal[Math.floor(pick() * legal.length)];
      const probe = g.clone();
      assert.ok(probe.placeTile(p.x, p.y, p.rot), 'listed placements are accepted');
      const slots = probe.meepleSlots();
      const k = Math.floor(pick() * (slots.length + 1));
      return { x: p.x, y: p.y, rot: p.rot, slot: k < slots.length ? { kind: slots[k].kind, idx: slots[k].idx } : null };
    };
    let scores = [0, 0];
    const { game } = playGame(seed, randomMove, {
      onMove: g => { checkInvariants(g, scores); scores = g.players.map(p => p.score); },
    });
    assert.strictEqual(game.phase, 'end');
    assert.strictEqual(game.bagTotal, 0);
    assert.strictEqual(game.meeples.size + game.players[0].meeples + game.players[1].meeples, 14);
    // an illegal placement is refused
    const g = new Game({ seed });
    g.draw();
    assert.strictEqual(g.placeTile(5, 5, 0), false);
  }
});

test('engine: replaying a game\'s events gives the same position', () => {
  const pick = mulberry32(99);
  const { game, events } = playGame(4, g => {
    const legal = g.legalPlacements();
    const p = legal[Math.floor(pick() * legal.length)];
    return { x: p.x, y: p.y, rot: p.rot, slot: null };
  });
  const copy = replay(events);
  assert.deepStrictEqual(copy.players.map(p => [p.score, p.meeples]), game.players.map(p => [p.score, p.meeples]));
  assert.deepStrictEqual([...copy.board.keys()], [...game.board.keys()]);
  assert.strictEqual(copy.phase, 'end');
});
