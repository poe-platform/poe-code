const assert = require('node:assert');
// Recorded with Node 22.23.5 and 24.22.3: both agree on every outcome.
const aggregate = (errors, options) => new AggregateError(errors, 'outer', options);
const cases = [
  ['empty', aggregate([]), aggregate([]), true],
  ['same members', aggregate([new Error('a')]), aggregate([new Error('a')]), true],
  ['different members', aggregate([new Error('a')]), aggregate([new Error('b')]), false],
  ['empty versus nonempty', aggregate([]), aggregate([new Error('a')]), false],
  ['different lengths', aggregate([1]), aggregate([1, 2]), false],
  ['member order', aggregate([1, 2]), aggregate([2, 1]), false],
  ['nested aggregates', aggregate([aggregate([1])]), aggregate([aggregate([2])]), false],
  ['loose members', aggregate([1]), aggregate(['1']), true, false],
  ['equal cause', aggregate([], { cause: new Error('a') }), aggregate([], { cause: new Error('a') }), true],
  ['different cause', aggregate([], { cause: new Error('a') }), aggregate([], { cause: new Error('b') }), false],
  ['ordinary errors equal', new Error('a'), new Error('a'), true],
  ['ordinary errors different', new Error('a'), new Error('b'), false],
  ['ordinary cause equal', new Error('x', { cause: { a: 1 } }), new Error('x', { cause: { a: 1 } }), true],
  ['ordinary cause different', new Error('x', { cause: { a: 1 } }), new Error('x', { cause: { a: 2 } }), false],
];
const left = aggregate([]), right = aggregate([]);
left.errors.push(left);
right.errors.push(right);
cases.push(['cyclic members', left, right, true]);
const wrappers = [
  value => value,
  value => [value],
  value => new Map([['error', value]]),
  value => new Map([[value, 'error']]),
];
let checked = 0;
for (const [name, compare] of Object.entries({
  deepEqual: assert.deepEqual,
  deepStrictEqual: assert.deepStrictEqual,
  'assert.strict.deepEqual': assert.strict.deepEqual,
  'assert/strict.deepEqual': require('node:assert/strict').deepEqual,
})) {
  for (const [label, left, right, loose, strict = loose] of cases) {
    for (const wrap of wrappers) {
      const expected = (name === 'deepEqual' ? loose : strict) ? 'equal' : 'ERR_ASSERTION';
      let outcome = 'equal';
      try { compare(wrap(left), wrap(right)); }
      catch (error) { outcome = error.code; }
      if (outcome !== expected) throw Error(name + ': ' + label + ': expected ' + expected + ', got ' + outcome);
      checked++;
    }
  }
}
console.log(checked + ' aggregate comparisons passed');
