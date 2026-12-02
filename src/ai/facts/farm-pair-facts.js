// Twelve rule facts about pairs of meepled farms that a later tile could merge (the "S" facts).
//
// For every pair of farms with meeples whose merge would change a majority, and every common empty cell of the two
// farms, the facts count the bag copies that would join them there. Three weights are summed: the chance that at
// least one cell gets a joiner (1 - product of misses), the summed per-cell chance, and 1; each times the swing in
// finished-city points (facts 0-5) and in open cities (facts 6-11), split into good (even index) and bad (odd).
'use strict';

const { TILE_IDS, rotated } = require('../../game/tiles');
const { KIND_COUNT, KIND_INDEX, DELTA_X, DELTA_Y, OPPOSITE_SIDE, sign } = require('./geometry');

const FACT_COUNT = 12;
const PACKED_MASK_SHIFT = 12;

// per kind/rotation: the packed edge code, the half-edges (0..7) of each field, and for each of my half-edges the field
// of a neighbour across that side (-1 when the side is a city edge or there is no field)
const CODE = new Int32Array(KIND_COUNT * 4), FIELD_HALVES = new Array(KIND_COUNT * 4), NEIGHBOUR_FIELD = new Array(KIND_COUNT * 4);
const halfIndex = h => 2 * (+h[0]) + (h[1] === 'a' ? 0 : 1);
for (let t = 0; t < KIND_COUNT; t++) for (let r = 0; r < 4; r++) {
  const rf = rotated(TILE_IDS[t], r);
  CODE[t * 4 + r] = rf.code;
  FIELD_HALVES[t * 4 + r] = rf.fields.map(f => f.h.map(halfIndex));
  const nb = new Int8Array(8).fill(-1);
  for (let os = 0; os < 4; os++) {
    if (rf.edges[os] === 'C') continue;
    for (let h = 0; h < 2; h++) { const theirHalf = os + (h === 0 ? 'b' : 'a'); nb[os * 2 + h] = rf.fields.findIndex(f => f.h.includes(theirHalf)); }
  }
  NEIGHBOUR_FIELD[t * 4 + r] = nb;
}
// pair (i < j) of up to 8 distinct roots -> bit index (28 pairs)
const PAIR_BIT = [];
for (let i = 0; i < 8; i++) { PAIR_BIT.push([]); for (let j = 0; j < 8; j++) PAIR_BIT[i].push(0); }
{ let b = 0; for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) { PAIR_BIT[i][j] = PAIR_BIT[j][i] = b++; } }
const rootOfHalf = new Int32Array(8);   // scratch: half-edge of the cell -> index of its root, or -1

/**
 * Adds the 12 farm-pair facts of afterstate g from seat `me` into o[base..base+11] (the caller zeroes them).
 */
function farmPairFacts(g, me, o, base) {
  if (g.phase === 'end') return;
  const bagLeft = g.bagTotal;
  if (!bagLeft) return;
  // meeples on farms, counted as [mine, theirs], by root in first-meeple order
  const lead = new Map();
  for (const [seg, seat] of g.meeples) {
    const r = g.uf.find(seg);
    const p = g.uf.pay.get(r);
    if (!p || p.t !== 'f') continue;
    let a = lead.get(r);
    if (!a) { a = [0, 0]; lead.set(r, a); }
    a[seat === me ? 0 : 1]++;
  }
  if (lead.size < 2) return;
  const roots = [...lead.keys()];
  const farmValue = rt => {
    const p = g.uf.pay.get(rt);
    const fin = new Set(), unf = new Set();
    for (const ck of p.cities) { const cr = g.uf.find(ck), cp = g.uf.pay.get(cr); if (!cp) continue; (cp.open === 0 ? fin : unf).add(cr); }
    return [3 * fin.size, unf.size];
  };
  // cell -> Map(pair key -> copies in the bag that join that pair of farms on that cell)
  const joinersByCell = new Map();
  const joinersAt = k => {
    let m = joinersByCell.get(k);
    if (m) return m;
    m = new Map();
    const c = k.indexOf(','), x = +k.slice(0, c), y = +k.slice(c + 1);
    const packed = g.frontier.get(k);
    if (packed === undefined) { joinersByCell.set(k, m); return m; }
    const req = packed & 0xfff, mask = packed >> PACKED_MASK_SHIFT;
    const distinctRoots = [];
    for (let i = 0; i < 8; i++) rootOfHalf[i] = -1;
    for (let s = 0; s < 4; s++) {
      const nk = (x + DELTA_X[s]) + ',' + (y + DELTA_Y[s]);
      const nb = g.board.get(nk);
      if (!nb) continue;
      const fieldAcross = NEIGHBOUR_FIELD[KIND_INDEX[nb.id] * 4 + nb.rot], os = OPPOSITE_SIDE[s];
      for (let h = 0; h < 2; h++) {
        const ni = fieldAcross[os * 2 + h];
        if (ni >= 0) {
          const rt = g.uf.find(`f|${nk}|${ni}`);
          let ui = distinctRoots.indexOf(rt);
          if (ui < 0) { ui = distinctRoots.length; distinctRoots.push(rt); }
          rootOfHalf[2 * s + h] = ui;
        }
      }
    }
    if (distinctRoots.length < 2) { joinersByCell.set(k, m); return m; }
    const pairKey = [];
    for (let i = 0; i < distinctRoots.length; i++) for (let j = i + 1; j < distinctRoots.length; j++) {
      pairKey[PAIR_BIT[i][j]] = distinctRoots[i] < distinctRoots[j] ? distinctRoots[i] + '#' + distinctRoots[j] : distinctRoots[j] + '#' + distinctRoots[i];
    }
    for (let t = 0; t < KIND_COUNT; t++) {
      const copies = g.bag[TILE_IDS[t]];
      if (!copies) continue;
      let joined = 0;   // bit mask over pairs
      for (let r = 0; r < 4; r++) {
        if ((CODE[t * 4 + r] & mask) !== req) continue;   // the engine's placement test
        for (const halves of FIELD_HALVES[t * 4 + r]) {
          let rs = 0;
          for (const hi of halves) { const ui = rootOfHalf[hi]; if (ui >= 0) rs |= 1 << ui; }
          for (let i = 0; i < distinctRoots.length; i++) if ((rs >> i) & 1) for (let j = i + 1; j < distinctRoots.length; j++) if ((rs >> j) & 1) joined |= 1 << PAIR_BIT[i][j];
        }
      }
      for (let b = 0; joined; b++, joined >>>= 1) if (joined & 1) { const pk = pairKey[b]; m.set(pk, (m.get(pk) || 0) + copies); }
    }
    joinersByCell.set(k, m);
    return m;
  };
  for (let i = 0; i < roots.length; i++) for (let j = i + 1; j < roots.length; j++) {
    const ra = roots[i], rb = roots[j], ca = lead.get(ra), cb = lead.get(rb);
    const sA = sign(ca[0] - ca[1]), sB = sign(cb[0] - cb[1]), sAB = sign(ca[0] + cb[0] - ca[1] - cb[1]);
    if (sA === sAB && sB === sAB) continue;
    const pa = g.uf.pay.get(ra), pb = g.uf.pay.get(rb);
    const small = pa.ends.size <= pb.ends.size ? pa : pb, big = small === pa ? pb : pa;
    const pk = ra < rb ? ra + '#' + rb : rb + '#' + ra;
    let miss = 1, chanceSum = 0;
    for (const e of small.ends) {
      if (!big.ends.has(e) || !g.frontier.has(e)) continue;
      const w = joinersAt(e).get(pk) || 0;
      if (!w) continue;
      miss *= 1 - Math.min(1, w / bagLeft); chanceSum += w / bagLeft;
    }
    if (chanceSum <= 0) continue;
    const [fa, ua] = farmValue(ra), [fb, ub] = farmValue(rb);
    const dFinished = sAB * (fa + fb) - sA * fa - sB * fb, dOpen = sAB * (ua + ub) - sA * ua - sB * ub;
    const weights = [1 - miss, chanceSum, 1];
    for (let v = 0; v < 2; v++) {
      const d = v === 0 ? dFinished : dOpen;
      if (!d) continue;
      for (let w = 0; w < 3; w++) o[base + v * 6 + w * 2 + (d > 0 ? 0 : 1)] += weights[w] * d;
    }
  }
}

module.exports = { farmPairFacts, FACT_COUNT };
