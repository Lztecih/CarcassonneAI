# CarcassonneAI

A browser Carcassonne (base game, two players) that you play against an AI. The AI runs entirely in the browser: a four-move expectimax search over the tile draws with a small value network.

## Files

- `public/index.html`: the game page with fixed settings (AI level Master, up to 15 s a move, random tiles).
- `public/full.html`: the page with all settings (tile choice, thinking time, hints). Open it as `full#demo` for the newest AI.
- `public/gnn.json`: network weights used by an older level.
- `functions/api/`: Cloudflare Pages Functions. `save-game.js` stores a finished game, `games.js` lists stored games (protected by a secret), `move.js` is a proxy to an optional AI worker.

## Deploy

Cloudflare Pages: `npx wrangler pages deploy public --project-name <your project>`.
The functions expect a KV namespace bound as `GAMES` and a secret named `GAMES_TOKEN` (see `wrangler.toml`).

## Notes

Unofficial fan project. Carcassonne is a trademark of Hans im Glück Verlags-GmbH. The tile drawings are original.

## License

MIT. See `LICENSE`. The licence covers the code, the network weights and the tile drawings in this repository, not the Carcassonne name.
