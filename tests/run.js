#!/usr/bin/env node
// Runs every tests/*.test.js with node alone: node tests/run.js [name-filter]
'use strict';

const fs = require('fs');
const path = require('path');

const tests = [];
global.test = (name, fn) => tests.push({ name, fn });

const filter = process.argv[2] || '';
for (const f of fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort()) require(path.join(__dirname, f));

(async () => {
  let failed = 0;
  for (const t of tests) {
    if (filter && !t.name.includes(filter)) continue;
    const t0 = Date.now();
    try {
      await t.fn();
      console.log(`ok    ${t.name} (${Date.now() - t0} ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${t.name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`);
    }
  }
  console.log(failed ? `${failed} test(s) failed` : 'all tests passed');
  process.exitCode = failed ? 1 : 0;
})();
