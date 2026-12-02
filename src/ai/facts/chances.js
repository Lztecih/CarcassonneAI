// Exact draw chances used by the rule facts. Tiles are drawn without replacement from a bag of B tiles, the two players
// alternating; the player to move draws first.
'use strict';

const MAX_BAG = 80;
// binomial coefficients up to 80, as doubles (exact far beyond what the bag needs)
const BINOMIAL = [];
for (let n = 0; n <= MAX_BAG; n++) {
  BINOMIAL.push(new Float64Array(n + 1));
  BINOMIAL[n][0] = BINOMIAL[n][n] = 1;
  for (let k = 1; k < n; k++) BINOMIAL[n][k] = BINOMIAL[n - 1][k - 1] + BINOMIAL[n - 1][k];
}
const choose = (n, k) => (n < 0 || k < 0 || k > n ? 0 : BINOMIAL[n][k]);

/** Chance that at least one of K wanted copies is among n draws from a bag of B tiles. */
function hitAtLeastOnce(K, B, n) {
  return K <= 0 || n <= 0 || B <= 0 ? 0 : 1 - choose(B - K, n) / choose(B, n);
}

/**
 * The race between two players for a set of tiles: player 1 (to move) wants u1 copies only he can use, player 2 wants
 * u2 copies, and c copies are useful to both. Draws alternate, player 1 first, for up to jMax draws.
 * Returns { p1, p2, none }: the chance that player 1 (or 2) draws a useful copy first, or that nobody does.
 */
function raceExact(u1, u2, c, B, jMax) {
  const R = B - u1 - u2 - c;
  // chance that nobody has a useful copy after t draws (player 1 drew ceil(t/2), player 2 floor(t/2))
  const noneAfter = t => {
    const o = Math.ceil(t / 2), e = Math.floor(t / 2);
    let s = 0;
    for (let i = 0; i <= Math.min(u2, o); i++) s += choose(u2, i) * choose(R, o - i) * choose(R - (o - i) + u1, e);
    return s / (choose(B, o) * choose(B - o, e));
  };
  let p1 = 0, p2 = 0, prev = 1;
  for (let j = 1; j <= jMax; j++) { const cur = noneAfter(j); if (j % 2) p1 += prev - cur; else p2 += prev - cur; prev = cur; }
  return { p1, p2, none: prev };
}

// race() is a pure function of five small integers, so its answers are kept (emptied whole when full).
const raceMemo = new Map();
const RACE_MEMO_MAX = 10000;
const isSmall = v => Number.isInteger(v) && v >= 0 && v <= MAX_BAG;
/** raceExact with a memo. */
function race(u1, u2, c, B, jMax) {
  if (!(isSmall(u1) && isSmall(u2) && isSmall(c) && isSmall(B) && isSmall(jMax))) return raceExact(u1, u2, c, B, jMax);
  const key = (((u1 * 81 + u2) * 81 + c) * 81 + B) * 81 + jMax;
  let r = raceMemo.get(key);
  if (r === undefined) {
    r = raceExact(u1, u2, c, B, jMax);
    if (raceMemo.size >= RACE_MEMO_MAX) raceMemo.clear();
    raceMemo.set(key, r);
  }
  return r;
}

module.exports = { choose, hitAtLeastOnce, race, raceExact };
