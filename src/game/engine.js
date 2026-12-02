// The rules engine: a two-player game of the Carcassonne base game, without farmers' special cases beyond the base
// rules and without any user interface.
//
// Features are kept in a union-find that grows as tiles are laid. Segment keys:
//   c|x,y|i  city group i of the tile at (x, y)      r|x,y|i  road group i
//   f|x,y|i  field i                                  m|x,y    the monastery
// Each root carries a payload: cities and roads count their open ends ("open") and keep the empty cells they still
// need ("ends"); fields keep the city segments they touch; monasteries count their eight neighbours ("n").
// A loop that closes on itself still uses up two open ends.
//
// Cloning is cheap: a clone shares the payload objects with the original, and whichever game changes a shared payload
// first copies it (copy-on-write). Search clones games many thousands of times per move, so this matters.
'use strict';

const { TILES, START_TILE, rotated, fullBag } = require('./tiles');

const DELTAS = [[0, -1], [1, 0], [0, 1], [-1, 0]];   // N E S W
const OPPOSITE_SIDE = [2, 3, 0, 1];
const MEEPLES_PER_PLAYER = 7;
const TILES_IN_BAG_AT_START = 71;                     // 72 tiles less the start tile on the table
const PACKED_MASK_SHIFT = 12;                         // frontier entries are requirement | (mask << 12)

// packed edge codes per tile kind and rotation, so a placement test needs no rotated() lookup
const ROTATION_CODES = {};
for (const id of Object.keys(TILES)) ROTATION_CODES[id] = [0, 1, 2, 3].map(r => rotated(id, r).code);

/**
 * The seeded random number generator used everywhere (mulberry32): returns a function giving floats in [0, 1).
 * @param {number} seed
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ union-find with copy-on-write payloads
function copyPayload(p) {
  const q = { ...p };
  if (p.tiles) q.tiles = new Set(p.tiles);
  if (p.cities) q.cities = new Set(p.cities);
  if (p.ends) q.ends = new Set(p.ends);
  return q;
}

class UnionFind {
  constructor() {
    this.parent = new Map();   // key -> parent key
    this.pay = new Map();      // root key -> payload
    this.own = new Set();      // payloads this instance may change in place (made or copied since its last clone)
  }
  add(key, payload) { this.parent.set(key, key); this.pay.set(key, payload); this.own.add(payload); }
  /** The payload of root `r`, ready to be changed: copied first when it is shared with another instance. */
  mutable(r) {
    let p = this.pay.get(r);
    if (!this.own.has(p)) { p = copyPayload(p); this.pay.set(r, p); this.own.add(p); }
    return p;
  }
  find(key) {
    let r = key;
    while (this.parent.get(r) !== r) r = this.parent.get(r);
    let c = key;
    while (this.parent.get(c) !== r) { const next = this.parent.get(c); this.parent.set(c, r); c = next; }
    return r;
  }
  has(key) { return this.parent.has(key); }
  /** Merges b's set into a's; `mergeFn(payloadA, payloadB)` combines the payloads. Returns the surviving root. */
  unite(a, b, mergeFn) {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return ra;
    const pa = this.mutable(ra), pb = this.pay.get(rb);
    this.parent.set(rb, ra);
    this.pay.delete(rb);
    this.pay.set(ra, mergeFn(pa, pb));
    return ra;
  }
  clone() {
    const u = new UnionFind();
    u.parent = new Map(this.parent);
    u.pay = new Map(this.pay);   // shared payloads
    this.own = new Set();        // after a clone neither side may change a shared payload in place
    return u;
  }
}

// ------------------------------------------------------------------ the game
class Game {
  /**
   * @param {{seed?: number, players?: {name: string}[]}} [opts] the seed drives the random tile draws
   */
  constructor(opts = {}) {
    const seed = opts.seed ?? ((Math.random() * 2 ** 31) | 0);
    this.seed = seed;
    this.rng = mulberry32(seed);
    // Real draws use their own stream, so the tiles a player sees do not depend on how much the AI searched. Clones
    // draw from `rng` instead (see clone()).
    this.drawRng = mulberry32((seed ^ 0x9E3779B9) >>> 0);
    this.players = (opts.players || [{ name: 'Player 1' }, { name: 'Player 2' }])
      .map((p, i) => ({ name: p.name, score: 0, meeples: MEEPLES_PER_PLAYER, id: i }));
    this.cur = 0;
    this.turn = 1;
    // "x,y" -> { id, rot, by }; by = seat + 4 * turn of the player who laid it (-1 for the start tile)
    this.board = new Map();
    // empty cells touching the board -> their placement requirement, packed as req | (mask << 12): a tile code fits
    // when (code & mask) === req. Kept up to date on every placement, so legality never rescans the board.
    this.frontier = new Map();
    this.bag = {};   // tile kind -> copies left
    for (const id of fullBag()) this.bag[id] = (this.bag[id] || 0) + 1;
    this.bag[START_TILE] -= 1;
    this.bagTotal = TILES_IN_BAG_AT_START;
    this.discards = [];
    this.uf = new UnionFind();
    this.meeples = new Map();   // segment key -> seat
    this.monasteries = [];      // ["x,y", ...]
    this.currentTile = null;
    this.lastPlaced = null;     // { x, y, id, rot }
    this.phase = 'draw';        // draw | place | meeple | end
    this.events = [];           // the scoring of the most recent move
    this.finalEvents = [];      // the final scoring
    this._placeTileRaw(0, 0, START_TILE, 0);
  }

  key(x, y) { return x + ',' + y; }
  tileAt(x, y) { return this.board.get(this.key(x, y)); }

  /** A copy for search. It shares the search stream `rng` and draws from it, never from the real draw stream. */
  clone() {
    const g = Object.create(Game.prototype);
    g.seed = this.seed;
    g.rng = this.rng;
    g.drawRng = this.rng;
    g.players = this.players.map(p => ({ ...p }));
    g.cur = this.cur;
    g.turn = this.turn;
    g.board = new Map(this.board);
    g.frontier = new Map(this.frontier);
    g.bag = { ...this.bag };
    g.bagTotal = this.bagTotal;
    g.discards = [...this.discards];
    g.uf = this.uf.clone();
    g.meeples = new Map(this.meeples);
    g.monasteries = [...this.monasteries];
    g.currentTile = this.currentTile;
    g.lastPlaced = this.lastPlaced && { ...this.lastPlaced };
    g.phase = this.phase;
    g.events = [];
    g.finalEvents = [];
    return g;
  }

  // ------------------------------------------------------------------ drawing
  /**
   * Draws a tile: the named kind when `tileId` is given, otherwise a random one from the draw stream. A random tile
   * with no legal placement is discarded and the next one drawn; when the bag runs out the game ends.
   * @returns {{ok: boolean, reason?: string, discarded?: string[], gameOver?: boolean}}
   */
  draw(tileId = null) {
    if (this.phase !== 'draw') return { ok: false, reason: 'wrong phase' };
    if (tileId) {
      if (!(this.bag[tileId] > 0)) return { ok: false, reason: 'not in bag' };
      if (this.legalPlacements(tileId).length === 0) return { ok: false, reason: 'unplayable' };
      this.bag[tileId]--; this.bagTotal--;
      this.currentTile = tileId;
      this.phase = 'place';
      return { ok: true, discarded: [] };
    }
    const discarded = [];
    while (this.bagTotal > 0) {
      const id = this._randomFromBag();
      this.bag[id]--; this.bagTotal--;
      if (this.legalPlacements(id).length > 0) {
        this.currentTile = id;
        this.phase = 'place';
        return { ok: true, discarded };
      }
      discarded.push(id);
      this.discards.push(id);
    }
    this._finishGame();
    return { ok: true, discarded, gameOver: true };
  }

  /** Puts the tile in hand back into the bag (replaying a game). */
  undraw() {
    if (this.phase !== 'place' || !this.currentTile) return false;
    this.bag[this.currentTile]++; this.bagTotal++;
    this.currentTile = null; this.phase = 'draw';
    return true;
  }
  /** Takes a named tile that fits nowhere out of the bag as a discard (replaying a game's discards). */
  discardFromBag(tileId) {
    if (this.phase !== 'draw' || !(this.bag[tileId] > 0)) return false;
    if (this.legalPlacements(tileId).length > 0) return false;   // a playable tile must be played
    this.bag[tileId]--; this.bagTotal--;
    this.discards.push(tileId);
    return true;
  }
  /** Drops the tile in hand as unplayable. */
  discardCurrent() {
    if (this.phase !== 'place' || !this.currentTile) return false;
    this.discards.push(this.currentTile);
    this.currentTile = null; this.phase = 'draw';
    return true;
  }

  _randomFromBag() {
    let n = Math.floor((this.drawRng || this.rng)() * this.bagTotal);
    for (const id of Object.keys(this.bag)) {
      const c = this.bag[id];
      if (n < c) return id;
      n -= c;
    }
    return Object.keys(this.bag).find(id => this.bag[id] > 0);
  }

  // ------------------------------------------------------------------ placement
  canPlace(id, rot, x, y) {
    const packed = this.frontier.get(this.key(x, y));
    if (packed === undefined) return false;   // occupied, or not touching the board
    return (ROTATION_CODES[id][rot] & (packed >> PACKED_MASK_SHIFT)) === (packed & 0xfff);
  }

  /** Every legal (x, y, rot) for tile `id` (default: the tile in hand), in frontier order, rotations 0..3. */
  legalPlacements(id = this.currentTile) {
    const out = [];
    if (!id) return out;
    const codes = ROTATION_CODES[id];
    for (const [k, packed] of this.frontier) {
      const req = packed & 0xfff, mask = packed >> PACKED_MASK_SHIFT;
      let x = null, y = null;
      for (let r = 0; r < 4; r++) {
        if ((codes[r] & mask) !== req) continue;
        if (x === null) { const c = k.indexOf(','); x = +k.slice(0, c); y = +k.slice(c + 1); }
        out.push({ x, y, rot: r });
      }
    }
    return out;
  }

  // records that side `side` of the empty cell `key` must show edge type `code`
  _requireEdge(key, side, code) {
    const shift = side * 3;
    const prev = this.frontier.get(key) || 0;
    this.frontier.set(key, (prev & ~((7 << shift) | (7 << (shift + PACKED_MASK_SHIFT))))
      | (code << shift) | (7 << (shift + PACKED_MASK_SHIFT)));
  }

  /** Lays the tile in hand; the game then waits for the meeple decision (placeMeeple). */
  placeTile(x, y, rot) {
    if (this.phase !== 'place') return false;
    if (!this.canPlace(this.currentTile, rot, x, y)) return false;
    this._placeTileRaw(x, y, this.currentTile, rot, this.cur + 4 * this.turn);
    this.lastPlaced = { x, y, id: this.currentTile, rot };
    this.currentTile = null;
    this.phase = 'meeple';
    return true;
  }

  _placeTileRaw(x, y, id, rot, by = -1) {
    const rf = rotated(id, rot);
    const k = this.key(x, y);
    this.board.set(k, { id, rot, by });

    // this cell leaves the frontier; its empty neighbours gain a requirement
    this.frontier.delete(k);
    for (let s = 0; s < 4; s++) {
      const nk = this.key(x + DELTAS[s][0], y + DELTAS[s][1]);
      if (this.board.has(nk)) continue;
      this._requireEdge(nk, OPPOSITE_SIDE[s], (rf.code >> (s * 3)) & 7);
    }

    // the new segments (ends = empty cells the feature still needs)
    const endCells = group => {
      const cells = new Set();
      for (const e of group) {
        const nk = this.key(x + DELTAS[e][0], y + DELTAS[e][1]);
        if (!this.board.has(nk)) cells.add(nk);
      }
      return cells;
    };
    rf.cities.forEach((group, i) => this.uf.add(`c|${k}|${i}`, {
      t: 'c', tiles: new Set([k]), pen: rf.pennant ? 1 : 0, open: group.length, ends: endCells(group),
    }));
    rf.roads.forEach((group, i) => this.uf.add(`r|${k}|${i}`, {
      t: 'r', tiles: new Set([k]), open: group.length, ends: endCells(group),
    }));
    rf.fields.forEach((f, i) => {
      const ends = new Set();
      for (const h of f.h) {
        const e = +h[0];
        const nk = this.key(x + DELTAS[e][0], y + DELTAS[e][1]);
        if (!this.board.has(nk)) ends.add(nk);
      }
      this.uf.add(`f|${k}|${i}`, {
        t: 'f', tiles: new Set([k]), cities: new Set(f.c.map(ci => `c|${k}|${ci}`)), ends,
      });
    });
    if (rf.monastery) {
      this.uf.add(`m|${k}`, { t: 'm', x, y, n: 0 });
      this.monasteries.push(k);
    }

    // join across every occupied side
    for (let s = 0; s < 4; s++) {
      const nx = x + DELTAS[s][0], ny = y + DELTAS[s][1];
      const nb = this.tileAt(nx, ny);
      if (!nb) continue;
      const nk = this.key(nx, ny);
      const nrf = rotated(nb.id, nb.rot);
      const os = OPPOSITE_SIDE[s];
      const edgeType = rf.edges[s];

      if (edgeType === 'C') {
        const mi = rf.cities.findIndex(group => group.includes(s));
        const ni = nrf.cities.findIndex(group => group.includes(os));
        this._uniteOpen(`c|${k}|${mi}`, `c|${nk}|${ni}`, k);
      } else if (edgeType === 'R') {
        const mi = rf.roads.findIndex(group => group.includes(s));
        const ni = nrf.roads.findIndex(group => group.includes(os));
        this._uniteOpen(`r|${k}|${mi}`, `r|${nk}|${ni}`, k);
      }
      // fields: my half (s, h) touches the neighbour's half (os, the other letter)
      for (const h of ['a', 'b']) {
        const myHalf = s + h, theirHalf = os + (h === 'a' ? 'b' : 'a');
        const mi = rf.fields.findIndex(f => f.h.includes(myHalf));
        const ni = nrf.fields.findIndex(f => f.h.includes(theirHalf));
        if (mi >= 0 && ni >= 0) {
          const fa = this.uf.find(`f|${k}|${mi}`), fb = this.uf.find(`f|${nk}|${ni}`);
          if (fa === fb) {
            this.uf.mutable(fa).ends.delete(k);
          } else {
            this.uf.unite(`f|${k}|${mi}`, `f|${nk}|${ni}`, (a, b) => {
              for (const c of b.cities) a.cities.add(c);
              for (const t of b.tiles) a.tiles.add(t);
              for (const e of b.ends) a.ends.add(e);
              a.ends.delete(k);
              return a;
            });
          }
        }
      }
    }

    // monastery neighbour counts in the 3x3 square
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nk2 = this.key(x + dx, y + dy);
      if (!this.board.has(nk2)) continue;
      if (rf.monastery) this.uf.mutable(this.uf.find(`m|${k}`)).n++;
      const monasteryKey = `m|${nk2}`;
      if (this.uf.has(monasteryKey)) this.uf.mutable(this.uf.find(monasteryKey)).n++;
    }
  }

  _uniteOpen(a, b, filledCell) {
    const ra = this.uf.find(a), rb = this.uf.find(b);
    if (ra === rb) {
      const p = this.uf.mutable(ra);
      p.open -= 2;   // a loop closed: both ends used up
      p.ends.delete(filledCell);
      return;
    }
    this.uf.unite(a, b, (pa, pb) => {
      for (const t of pb.tiles) pa.tiles.add(t);
      for (const e of pb.ends) pa.ends.add(e);
      pa.pen = (pa.pen || 0) + (pb.pen || 0);
      pa.open = pa.open + pb.open - 2;
      pa.ends.delete(filledCell);
      return pa;
    });
  }

  // ------------------------------------------------------------------ meeples
  /** The meeple spots of the tile just laid whose feature nobody holds yet (empty when the mover has no meeple). */
  meepleSlots() {
    if (this.phase !== 'meeple' || !this.lastPlaced) return [];
    if (this.players[this.cur].meeples <= 0) return [];
    const { x, y, id, rot } = this.lastPlaced;
    const k = this.key(x, y);
    const rf = rotated(id, rot);
    const occupied = new Set();
    for (const segKey of this.meeples.keys()) occupied.add(this.uf.find(segKey));
    const slots = [];
    rf.cities.forEach((group, i) => {
      if (!occupied.has(this.uf.find(`c|${k}|${i}`))) slots.push({ kind: 'city', idx: i, key: `c|${k}|${i}` });
    });
    rf.roads.forEach((group, i) => {
      if (!occupied.has(this.uf.find(`r|${k}|${i}`))) slots.push({ kind: 'road', idx: i, key: `r|${k}|${i}` });
    });
    if (rf.monastery) slots.push({ kind: 'monastery', idx: 0, key: `m|${k}` });
    rf.fields.forEach((f, i) => {
      if (!occupied.has(this.uf.find(`f|${k}|${i}`))) slots.push({ kind: 'field', idx: i, key: `f|${k}|${i}` });
    });
    return slots;
  }

  /** Places a meeple on `slot` (from meepleSlots()), or none when `slot` is null; then scores and passes the turn. */
  placeMeeple(slot) {
    if (this.phase !== 'meeple') return false;
    if (slot) {
      const p = this.players[this.cur];
      if (p.meeples <= 0) return false;
      this.meeples.set(slot.key, this.cur);
      p.meeples--;
    }
    this._resolveScoring();
    return true;
  }
  skipMeeple() { return this.placeMeeple(null); }

  // ------------------------------------------------------------------ scoring
  _holders(rootKey) {
    const counts = this.players.map(() => 0);
    const segs = [];
    for (const [segKey, seat] of this.meeples) {
      if (this.uf.find(segKey) === rootKey) { counts[seat]++; segs.push(segKey); }
    }
    return { counts, segs };
  }
  // every player with the most meeples on the feature scores
  _award(counts, points) {
    const max = Math.max(...counts);
    const winners = [];
    if (max > 0) counts.forEach((c, i) => { if (c === max) { winners.push(i); this.players[i].score += points; } });
    return winners;
  }

  _resolveScoring() {
    this.events = [];
    const { x, y } = this.lastPlaced;
    const k = this.key(x, y);
    const t = this.tileAt(x, y);
    const rf = rotated(t.id, t.rot);
    const roots = new Set();
    rf.cities.forEach((group, i) => roots.add(this.uf.find(`c|${k}|${i}`)));
    rf.roads.forEach((group, i) => roots.add(this.uf.find(`r|${k}|${i}`)));
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const mk = `m|${this.key(x + dx, y + dy)}`;
      if (this.uf.has(mk)) roots.add(this.uf.find(mk));
    }
    for (const r of roots) {
      const p = this.uf.pay.get(r);
      if (!p) continue;
      let complete = false, points = 0;
      if (p.t === 'c') { complete = p.open === 0; points = 2 * p.tiles.size + 2 * p.pen; }
      else if (p.t === 'r') { complete = p.open === 0; points = p.tiles.size; }
      else if (p.t === 'm') { complete = p.n === 8; points = 9; }
      if (!complete) continue;
      const { counts, segs } = this._holders(r);
      if (segs.length) {
        const winners = this._award(counts, points);
        this.events.push({ type: p.t, pts: points, winners, tiles: p.tiles ? [...p.tiles] : [this.key(p.x, p.y)] });
        for (const s of segs) { this.players[this.meeples.get(s)].meeples++; this.meeples.delete(s); }
      }
    }
    this._advance();
  }

  _advance() {
    this.phase = 'draw';
    this.cur = (this.cur + 1) % this.players.length;
    this.turn++;
    if (this.bagTotal === 0) this._finishGame();
  }

  // final scoring: unfinished cities, roads and monasteries, and farms (3 points per finished city they touch)
  _finishGame() {
    this.phase = 'end';
    this.finalEvents = [];
    const byRoot = new Map();
    for (const [segKey, seat] of this.meeples) {
      const r = this.uf.find(segKey);
      if (!byRoot.has(r)) byRoot.set(r, []);
      byRoot.get(r).push({ segKey, seat });
    }
    for (const [r, holders] of byRoot) {
      const p = this.uf.pay.get(r);
      if (!p) continue;
      let points = 0, label = '';
      if (p.t === 'c') { points = p.tiles.size + p.pen; label = 'incomplete city'; }
      else if (p.t === 'r') { points = p.tiles.size; label = 'incomplete road'; }
      else if (p.t === 'm') { points = 1 + p.n; label = 'incomplete monastery'; }
      else if (p.t === 'f') {
        const cityRoots = new Set();
        for (const ck of p.cities) {
          const cr = this.uf.find(ck);
          const cp = this.uf.pay.get(cr);
          if (cp && cp.open === 0) cityRoots.add(cr);
        }
        points = 3 * cityRoots.size;
        label = `farm (${cityRoots.size} cities)`;
      }
      if (points <= 0) continue;
      const counts = this.players.map(() => 0);
      for (const h of holders) counts[h.seat]++;
      const winners = this._award(counts, points);
      this.finalEvents.push({ type: p.t, pts: points, winners, label });
    }
  }
}

module.exports = { Game, UnionFind, DELTAS, OPPOSITE_SIDE, mulberry32 };
