// The value of a position: the hand-written evaluation plus a small neural net's correction of it.
//
// Inputs: the 45 features (features.js, as they are) and the 108 rule facts (facts/, standardised with the mean and
// scale stored with the net). Two hidden layers of 64 and 32 ReLU units, one linear output. The net was trained by
// temporal-difference learning in self-play to predict the final score difference from the evaluation's residual.
'use strict';

const fs = require('fs');
const path = require('path');
const { evaluate } = require('./evaluation');
const { features, FEATURE_COUNT } = require('./features');
const { ruleFacts, RULE_FACT_COUNT } = require('./facts');

/** Decodes a base64 string of little-endian float64 values (bit-exact, including -0). */
function decodeFloat64(base64) {
  const bytes = Buffer.from(base64, 'base64');
  const out = new Float64Array(bytes.length / 8);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readDoubleLE(i * 8);
  return out;
}

function loadNet(file) {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const t = json.tensors;
  const net = {
    nFeatures: json.inputs.features, nFacts: json.inputs.ruleFacts, h1: json.hidden[0], h2: json.hidden[1],
    w1: decodeFloat64(t.w1), b1: decodeFloat64(t.b1), w2: decodeFloat64(t.w2), b2: decodeFloat64(t.b2),
    w3: decodeFloat64(t.w3), b3: decodeFloat64(t.b3)[0], factMean: decodeFloat64(t.factMean), factScale: decodeFloat64(t.factScale),
  };
  net.nIn = net.nFeatures + net.nFacts;
  if (net.nFeatures !== FEATURE_COUNT || net.nFacts !== RULE_FACT_COUNT || net.w1.length !== net.h1 * net.nIn
    || net.w2.length !== net.h2 * net.h1 || net.w3.length !== net.h2) throw new Error('value-net.json: unexpected shapes');
  return net;
}

const NET = loadNet(path.join(__dirname, '..', 'nets', 'value-net.json'));
// scratch of the forward pass (every entry is written before it is read)
const standardised = new Float64Array(NET.nFacts), hidden1 = new Float64Array(NET.h1), hidden2 = new Float64Array(NET.h2);

/**
 * The net's output for features f and raw rule facts x.
 * The facts are standardised first; each hidden unit sums its bias, then the features, then the facts, in index order.
 */
function netOutput(f, x) {
  const n = NET, F = n.nFeatures, nIn = n.nIn;
  for (let i = 0; i < n.nFacts; i++) standardised[i] = (x[i] - n.factMean[i]) / n.factScale[i];
  for (let j = 0; j < n.h1; j++) {
    let s = n.b1[j];
    const o = j * nIn;
    for (let i = 0; i < F; i++) s += n.w1[o + i] * f[i];
    for (let i = 0; i < n.nFacts; i++) s += n.w1[o + F + i] * standardised[i];
    hidden1[j] = s > 0 ? s : 0;
  }
  for (let j = 0; j < n.h2; j++) {
    let s = n.b2[j];
    const o = j * n.h1;
    for (let i = 0; i < n.h1; i++) s += n.w2[o + i] * hidden1[i];
    hidden2[j] = s > 0 ? s : 0;
  }
  let out = n.b3;
  for (let i = 0; i < n.h2; i++) out += n.w3[i] * hidden2[i];
  return out;
}

const factBuffer = new Float64Array(NET.nFacts);
/**
 * The value of afterstate `after` (a position just after a move, scoring resolved) from the seat of `mover`, the
 * player who has just moved: evaluate() plus the net's correction. Not for finished games (see teacher in luck.js).
 */
function value(after, mover) {
  const ev = evaluate(after, mover);
  const f = features(after, mover, ev);
  const x = ruleFacts(after, mover, factBuffer);
  return ev + netOutput(f, x);
}

module.exports = { value, netOutput, NET, decodeFloat64 };
