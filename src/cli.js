#!/usr/bin/env node
// Command line of the Carcassonne AI.
//
//   node src/cli.js play --seed 1 [--player four|two] [--plies N]
//       The AI plays both seats of a game; the tile order comes from the seed. Prints every move and the final score.
//       --player two uses the faster two-move player (the four-move search takes seconds per move).
//   node src/cli.js move --seed 1 --ply 20
//       The position before move 20 of the seeded game in which the two-move player made moves 1..19; prints the
//       four-move search's candidates, its leaders with their three- and four-move values, and its pick.
'use strict';

const { playGame, drawWithEvents } = require('./game/selfplay');
const { fourMoveDecision, twoMoveDecision } = require('./ai');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { args[argv[i].slice(2)] = argv[i + 1]; i++; } else args._.push(argv[i]);
  }
  return args;
}
const describe = mv => `(${mv.x},${mv.y}) rot ${mv.rot}` + (mv.slot ? `, meeple on ${mv.slot.kind} ${mv.slot.idx}` : '');
const fixed = v => (v >= 0 ? ' ' : '') + v.toFixed(3);

function play(seed, player, maxPlies) {
  const decide = player === 'two' ? twoMoveDecision : fourMoveDecision;
  console.log(`seed ${seed}, ${player}-move player on both seats`);
  const { game } = playGame(seed, g => {
    const tile = g.currentTile, t0 = Date.now();
    const mv = decide(g).move;
    process.stdout.write(`${String(g.turn).padStart(2)}  P${g.cur + 1}  tile ${tile}  ${describe(mv).padEnd(36)}`);
    return Object.assign({}, mv, { ms: Date.now() - t0 });
  }, {
    maxPlies,
    onMove: (g, ply, mv) => console.log(`score ${g.players[0].score}:${g.players[1].score}  (${mv.ms} ms)`),
  });
  if (game.phase === 'end') {
    for (const e of game.finalEvents) console.log(`final: ${e.label}, ${e.pts} to ${e.winners.map(w => 'P' + (w + 1)).join(' and ')}`);
    console.log(`final score  P1 ${game.players[0].score} : P2 ${game.players[1].score}`);
  } else console.log(`stopped after ${maxPlies} moves; score P1 ${game.players[0].score} : P2 ${game.players[1].score}`);
}

function move(seed, ply) {
  const { game } = playGame(seed, g => twoMoveDecision(g).move, { maxPlies: ply - 1 });
  if (game.phase !== 'end') drawWithEvents(game);
  if (game.phase !== 'place') { console.log(`the game of seed ${seed} ends before move ${ply}`); return; }
  const t0 = Date.now();
  const d = fourMoveDecision(game);
  console.log(`seed ${seed}, move ${ply}: P${game.cur + 1} to move with tile ${game.currentTile}, ${game.bagTotal} tiles left, ` +
    `score ${game.players[0].score}:${game.players[1].score}`);
  console.log('candidates (two-move value):');
  d.pool.forEach((k, i) => console.log(`  ${String(i).padStart(2)}  ${k.padEnd(16)} ${fixed(d.twoMoveValues[i])}${d.leaders.includes(i) ? '  leader' : ''}`));
  console.log('leaders      two-move   three-move   four-move');
  d.leaders.forEach((i, r) => console.log(`  ${d.pool[i].padEnd(16)} ${fixed(d.twoMoveValues[i])}   ${fixed(d.v3[r])}    ${fixed(d.v4[r])}`));
  console.log(`pick: ${d.key}  (${describe(d.move)}); three-move pick ${d.pool[d.threeMovePick]}, two-move pick ${d.pool[d.twoMovePick]}`);
  console.log(`searched ${d.counters.pairs} third-move replies, ${d.counters.nodes.exact} exact and ${d.counters.nodes.sampled} sampled fourth-move nodes in ${Date.now() - t0} ms`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const seed = args.seed !== undefined ? +args.seed : 1;
  if (!Number.isInteger(seed)) throw new Error('--seed must be an integer');
  if (cmd === 'play') play(seed, args.player === 'two' ? 'two' : 'four', args.plies !== undefined ? +args.plies : Infinity);
  else if (cmd === 'move') move(seed, args.ply !== undefined ? +args.ply : 1);
  else {
    console.log('usage: node src/cli.js play --seed 1 [--player four|two] [--plies N]\n       node src/cli.js move --seed 1 --ply 20');
    process.exitCode = cmd ? 1 : 0;
  }
}

main();
