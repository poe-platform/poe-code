const assert = require('node:assert');
const symbol = Symbol('shared');
// Recorded with Node 22.22.0 and 24.22.3: boxed payloads use SameValue,
// including in legacy deepEqual; enumerable properties are compared as well.
const cases = [
  ['number equal', Object(1), Object(1), true],
  ['number different', Object(1), Object(2), false],
  ['signed zero', Object(0), Object(-0), false],
  ['negative zero equal', Object(-0), Object(-0), true],
  ['NaN equal', Object(NaN), Object(NaN), true],
  ['NaN different', Object(NaN), Object(1), false],
  ['boolean equal', Object(false), Object(false), true],
  ['boolean different', Object(false), Object(true), false],
  ['bigint equal', Object(1n), Object(1n), true],
  ['bigint different', Object(1n), Object(2n), false],
  ['symbol equal', Object(symbol), Object(symbol), true],
  ['symbol different', Object(Symbol('same')), Object(Symbol('same')), false],
  ['registered symbol equal', Object(Symbol.for('same')), Object(Symbol.for('same')), true],
  ['string equal', Object('one'), Object('one'), true],
  ['string different', Object('one'), Object('two'), false],
  ['different boxed types', Object(1), Object(1n), false],
];
const overridden = () => { throw Error('must not call an overridden valueOf'); };
for (const value of [1, false, 1n, symbol, 'one']) {
  const left = Object(value), right = Object(value);
  Object.defineProperty(left, 'valueOf', { value: overridden });
  Object.defineProperty(right, 'valueOf', { value: overridden });
  cases.push([typeof value + ' overridden valueOf', left, right, true]);
  cases.push([typeof value + ' equal properties',
    Object.assign(Object(value), { extra: { value: 1 } }),
    Object.assign(Object(value), { extra: { value: 1 } }), true]);
  cases.push([typeof value + ' different properties',
    Object.assign(Object(value), { extra: 1 }),
    Object.assign(Object(value), { extra: 2 }), false]);
}
const wrappers = [
  value => value,
  value => ({ nested: value }),
  value => new Map([[value, 'value']]),
  value => new Map([['key', value]]),
  value => new Set([value]),
];
let checked = 0;
for (const [name, compare] of Object.entries({
  deepEqual: assert.deepEqual,
  deepStrictEqual: assert.deepStrictEqual,
  'assert.strict.deepEqual': assert.strict.deepEqual,
  'assert/strict.deepEqual': require('node:assert/strict').deepEqual,
})) {
  for (const [label, left, right, equal] of cases) {
    for (const wrap of wrappers) {
      let outcome = 'equal';
      try { compare(wrap(left), wrap(right)); }
      catch (error) { outcome = error.code; }
      if (outcome !== (equal ? 'equal' : 'ERR_ASSERTION')) {
        throw Error(name + ': ' + label + ': expected ' + equal + ', got ' + outcome);
      }
      checked++;
    }
  }
}
console.log(checked + ' boxed comparisons passed');
