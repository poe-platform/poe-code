const assert = require('node:assert');
const strict = require('node:assert/strict');
const symbol = Symbol.for('x');

// Recorded with native Node 22.23.5 and 24.22.3: [deepEqual, deepStrictEqual].
const cases = [
  ['different values', { [symbol]: 1 }, { [symbol]: 2 }, [true, false]],
  ['equal values', { [symbol]: 1 }, { [symbol]: 1 }, [true, true]],
  ['left only', { [symbol]: 1 }, {}, [true, false]],
  ['right only', {}, { [symbol]: 1 }, [true, false]],
  ['distinct symbols', { [Symbol('x')]: 1 }, { [Symbol('x')]: 1 }, [true, false]],
  ['hidden values', {}, {}, [true, true]],
  ['different strings', { x: 1 }, { x: 2 }, [false, false]],
  ['coerced strings', { x: 1 }, { x: '1' }, [true, false]],
];
let count = 0;
for (const [kind, create] of [
  ['object', () => ({})], ['array', () => [1]],
  ['Map', () => new Map([['key', 1]])], ['Set', () => new Set([1])],
]) {
  for (const [name, leftProperties, rightProperties, expected] of cases) {
    const left = Object.assign(create(), leftProperties);
    const right = Object.assign(create(), rightProperties);
    if (name === 'hidden values') {
      Object.defineProperty(left, symbol, { value: 1 });
      Object.defineProperty(right, symbol, { value: 2 });
    }
    for (const [compare, passes] of [
      [assert.deepEqual, expected[0]], [assert.deepStrictEqual, expected[1]],
      [strict.deepEqual, expected[1]],
    ]) {
      let result = true;
      try { compare(left, right); }
      catch (error) {
        assert.strictEqual(error.code, 'ERR_ASSERTION');
        result = false;
      }
      assert.strictEqual(result, passes, kind + ': ' + name);
      count++;
    }
  }
}
console.log(count + ' assertions passed');
