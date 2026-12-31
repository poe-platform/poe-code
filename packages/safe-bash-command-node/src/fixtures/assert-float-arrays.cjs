const assert = require('node:assert');
const strict = require('node:assert/strict');
const rows = [];
for (const Type of [Float32Array, Float64Array, Int32Array]) {
  for (const container of ['root', 'array', 'map']) {
    const wrap = value => container === 'array' ? [value] : container === 'map' ? new Map([['value', value]]) : value;
    for (const [api, compare] of [
      ['loose', assert.deepEqual], ['strict', assert.deepStrictEqual], ['strict alias', strict.deepEqual],
    ]) {
      const outcomes = [];
      for (const [left, right] of [
        [new Type([0]), new Type([-0])],
        [new Type([NaN]), new Type([NaN])],
        [new Type([1, 2]), new Type([1, 2])],
        [new Type([1, 2]), new Type([1, 3])],
        [new Type([1]), new Type([1, 2])],
        [new Type([99, 1, 2, 99]).subarray(1, 3), new Type([1, 2])],
        [Object.assign(new Type([1]), { extra: 1 }), Object.assign(new Type([1]), { extra: 2 })],
      ]) {
        try { compare(wrap(left), wrap(right)); outcomes.push('equal'); }
        catch (error) { outcomes.push(error.code); }
      }
      rows.push([Type.name, container, api, outcomes]);
    }
  }
}
console.log(JSON.stringify(rows));
