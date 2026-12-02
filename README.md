# CarcassonneAI

A browser Carcassonne (base game, two players) that you play against an AI. The AI runs entirely in the browser: a four-move expectimax search over the tile draws with a small value network.

## Files

- `public/index.html`: the game page with fixed settings (AI level Master, up to 15 s a move, random tiles).
- `public/full.html`: the page with all settings (tile choice, thinking time, hints). Open it as `full#demo` for the newest AI.
- `public/gnn.json`: network weights used by an older level.
- `functions/api/`: Cloudflare Pages Functions. `save-game.js` stores a finished game, `games.js` lists stored games (protected by a secret), `move.js` is a proxy to an optional AI worker.
- `src/`: the AI as readable source for node (no dependencies). `src/game/` holds the tiles, the rules engine and seeded self-play; `src/ai/` holds the evaluation, the net inputs, the value net, the draw tables and the two- and four-move search; `src/nets/value-net.json` holds the net's weights; `src/cli.js` is a small command line.
- `tests/`: tests for `src/`, run with node alone.

## How the AI works

**Value of a position.** After a move, the position is valued from the mover's seat as a hand-written evaluation plus a small neural net's correction of it. The evaluation (`src/ai/evaluation.js`) is the score difference plus, for every feature with meeples on it, the points it is expected to bring: open cities and roads are priced by the chance that each open end gets filled (how many tiles left in the bag fit that cell), monasteries by their missing neighbours, farms by the cities they touch, plus terms for meeples in hand and for two features that a later tile could merge. The net (`src/ai/value-net.js`) takes 153 inputs: 45 hand-made features of the position (`src/ai/features.js`, one of them the evaluation itself) and 108 rule facts (`src/ai/facts/`: which features can be blocked or killed by the tiles left, which meepled cities, roads and farms can be merged, and the exact chances of who draws a needed tile first). It has two hidden layers of 64 and 32 ReLU units and one output, which is added to the evaluation.

**Expected value over the tile draws.** The only chance in the game is the order of the tiles, so the search never takes a maximum over tiles: it averages over every tile kind that can be drawn and fits somewhere, weighted by its copies left. Inside the search a player's reply to a tile is chosen by a cheap rule (`src/ai/luck.js`): every placement is ordered by the evaluation, meeple options are added for the best four placements, and only the top six are valued by evaluation + net.

**Four moves.** A "move" is one tile placement; moves alternate between the players. The search (`src/ai/four-move.js`) looks at my move, the opponent's reply, my next move and his next reply:

1. The 16 best moves by evaluation + net form the pool (`src/ai/two-move.js`). For each, the draw table averages the opponent's best reply over the tile he draws next. That is the two-move value.
2. The four pool moves with the highest two-move values are the leaders.
3. For each leader, after each of his replies, my best reply is averaged over every tile I can draw (the three-move value).
4. After each of those replies, his best reply is averaged over his next tile: exactly over every kind when eight kinds or fewer fit, otherwise over two tile copies (four when 16 or fewer tiles are left) taken in a seeded order. The seed depends only on what both players can see (tiles on the board, both scores) and the two tiles drawn before, so all leaders are compared on the same sample. This is the four-move value.
5. The leader with the highest four-move value is played; ties go to the higher three-move value, then the higher two-move value, then the earlier pool move.

The search is deterministic: the same position always gives the same move.

**Which pages run it.** Both pages in `public/` run this player. `src/` is a cleaned, readable rewrite of the code in the pages' Web Worker blocks; on the positions it was checked on, it gives the same picks and the same values to the last bit. The pages spread the search over several workers under a time limit, and when the limit cuts the fourth move short they play the three-move pick; `src/` runs the whole search on one thread, without a clock. The extra deep look that `full.html#demo` adds on top of this player, and the pages' interface code, are not in `src/`.

**Run it.** Node 18 or newer, no install step:

```
node src/cli.js play --seed 1                 # the four-move AI plays both seats of a seeded game
node src/cli.js play --seed 1 --player two    # the same with the faster two-move player
node src/cli.js move --seed 1 --ply 20        # the four-move search's candidates, values and pick for one position
node tests/run.js                             # the tests (npm test does the same)
```

On the machine the code was checked on, with other jobs running, one four-move decision took up to about 14 seconds on one thread (less near the end of the game), so `play` with the four-move player takes several minutes; a whole game of the two-move player took about 35 seconds.

The tests check that seeded games are deterministic, that every move the AI makes in seeded games is legal, and that the four-move picks and values in a few seeded positions are the ones the pages' code computes.

## Deploy

Cloudflare Pages: `npx wrangler pages deploy public --project-name <your project>`.
The functions expect a KV namespace bound as `GAMES` and a secret named `GAMES_TOKEN` (see `wrangler.toml`).

## Notes

Unofficial fan project. Carcassonne is a trademark of Hans im Glück Verlags-GmbH. The tile drawings are original.

## License

MIT. See `LICENSE`. The licence covers the code, the network weights and the tile drawings in this repository, not the Carcassonne name.
