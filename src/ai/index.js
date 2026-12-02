// The AI's public entry points.
'use strict';

const { fourMoveDecision } = require('./four-move');
const { twoMoveDecision, candidatePool } = require('./two-move');
const { value } = require('./value-net');
const { evaluate } = require('./evaluation');
const { features } = require('./features');
const { ruleFacts } = require('./facts');
const { drawTable, drawLuck } = require('./luck');
const { applyMove } = require('./moves');

/**
 * The move the AI plays in position g (a tile in hand): { x, y, rot, slot: { kind, idx } | null }, or null.
 * @param {'four'|'two'} [player] the four-move search (the AI of the pages) or the faster two-move player
 */
function chooseMove(g, player = 'four') {
  const d = player === 'two' ? twoMoveDecision(g) : fourMoveDecision(g);
  return d ? d.move : null;
}

module.exports = { chooseMove, fourMoveDecision, twoMoveDecision, candidatePool, value, evaluate, features, ruleFacts,
  drawTable, drawLuck, applyMove };
