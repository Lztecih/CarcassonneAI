// The 108 rule facts of an afterstate: the second part of the value net's input.
//
//   offset  0  BLOCK  20  threats to the opponent's features (threat-facts.js, owner = opponent)
//   offset 20  GUARD  20  threats to my features (owner = me)
//   offset 40  CJOIN  18  merges of meepled cities (join-facts.js)
//   offset 58  RJOIN  18  merges of meepled roads
//   offset 76  FARM   20  merges of meepled farms and the richest unclaimed farm
//   offset 96  S      12  farm pairs and their joining cells (farm-pair-facts.js)
//
// They read only the rules engine's state (no evaluation weight). "me" is the seat the net values the position for.
'use strict';

const threat = require('./threat-facts');
const { FactsContext, joinFacts, farmFacts } = require('./join-facts');
const { farmPairFacts, FACT_COUNT: FARM_PAIR_COUNT } = require('./farm-pair-facts');

const FAMILIES = [['BLOCK', 20], ['GUARD', 20], ['CJOIN', 18], ['RJOIN', 18], ['FARM', 20], ['S', FARM_PAIR_COUNT]];
const RULE_FACT_COUNT = FAMILIES.reduce((n, [, size]) => n + size, 0);   // 108

const scratch = new Float64Array(20), farmPairScratch = new Float64Array(FARM_PAIR_COUNT);
let busy = false;

/**
 * The 108 rule facts of afterstate g from seat `me`, written into `out` (Float64Array of at least 108), which is returned.
 */
function ruleFacts(g, me, out) {
  if (busy) throw new Error('ruleFacts: re-entrant call');
  busy = true;
  try {
    const roots = new Map();
    // meepled features in the order of their first meeple in g.meeples
    const feats = new Map(), featList = [];
    const findRoot = k => { let r = roots.get(k); if (r === undefined) { r = g.uf.find(k); roots.set(k, r); } return r; };
    for (const [seg, seat] of g.meeples) {
      const r = findRoot(seg);
      let a = feats.get(r);
      if (!a) { a = { root: r, p: g.uf.pay.get(r), cnt: [0, 0], seg, segs: [[], []], ord: featList.length }; feats.set(r, a); featList.push(a); }
      a.cnt[seat]++; a.segs[seat].push(seg);
    }
    const { bag, bagMask } = threat.begin(g, roots, featList);
    const opp = 1 - me;
    let o = 0;
    threat.threatFacts(opp, scratch); for (let i = 0; i < 20; i++) out[o + i] = scratch[i]; o += 20;   // BLOCK
    threat.threatFacts(me, scratch); for (let i = 0; i < 20; i++) out[o + i] = scratch[i]; o += 20;    // GUARD
    const ctx = new FactsContext(g, Int32Array.from(bag), bagMask, roots, feats, featList);
    joinFacts(ctx, me, 'c', scratch); for (let i = 0; i < 18; i++) out[o + i] = scratch[i]; o += 18;   // CJOIN
    joinFacts(ctx, me, 'r', scratch); for (let i = 0; i < 18; i++) out[o + i] = scratch[i]; o += 18;   // RJOIN
    farmFacts(ctx, me, scratch); for (let i = 0; i < 20; i++) out[o + i] = scratch[i]; o += 20;        // FARM
    farmPairScratch.fill(0);
    farmPairFacts(g, me, farmPairScratch, 0);
    for (let i = 0; i < FARM_PAIR_COUNT; i++) out[o + i] = farmPairScratch[i];
    return out;
  } finally {
    threat.end();
    busy = false;
  }
}

module.exports = { ruleFacts, RULE_FACT_COUNT, FAMILIES };
