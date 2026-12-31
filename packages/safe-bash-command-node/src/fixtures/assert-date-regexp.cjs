const assert = require('node:assert');
const symbol = Symbol('tag');
const rows = [];
for (const [kind, create, different] of [
  ['Date', () => new Date(0), () => new Date(1)],
  ['RegExp', () => /x/g, () => /y/g],
]) {
  const cases = [
    ['bare', () => [create(), create()]],
    ['intrinsic', () => [create(), different()]],
    ['equal string', () => [Object.assign(create(), { tag: { value: 1 } }), Object.assign(create(), { tag: { value: 1 } })]],
    ['unequal string', () => [Object.assign(create(), { tag: 1 }), Object.assign(create(), { tag: 2 })]],
    ['missing string', () => [Object.assign(create(), { tag: 1 }), create()]],
    ['coerced string', () => [Object.assign(create(), { tag: 1 }), Object.assign(create(), { tag: '1' })]],
    ['equal symbol', () => [Object.assign(create(), { [symbol]: { value: 1 } }), Object.assign(create(), { [symbol]: { value: 1 } })]],
    ['unequal symbol', () => [Object.assign(create(), { [symbol]: 1 }), Object.assign(create(), { [symbol]: 2 })]],
    ['missing symbol', () => [Object.assign(create(), { [symbol]: 1 }), create()]],
    ['hidden string', () => [Object.defineProperty(create(), 'tag', { value: 1 }), Object.defineProperty(create(), 'tag', { value: 2 })]],
    ['hidden symbol', () => [Object.defineProperty(create(), symbol, { value: 1 }), Object.defineProperty(create(), symbol, { value: 2 })]],
    ['cycle', () => {
      const left = create(), right = create();
      left.self = left; right.self = right;
      return [left, right];
    }],
  ];
  if (kind === 'RegExp') {
    cases.push(['flags', () => [/x/g, /x/i]], ['lastIndex', () => [Object.assign(/x/g, { lastIndex: 1 }), /x/g]]);
  }
  for (const [name, pair] of cases) {
    for (const nested of [false, true]) {
      const [left, right] = pair();
      const outcomes = [];
      for (const method of ['deepEqual', 'deepStrictEqual']) {
        try {
          assert[method](nested ? [left] : left, nested ? [right] : right);
          outcomes.push('equal');
        } catch (error) { outcomes.push(error.code || error.name); }
      }
      rows.push([kind, name, nested, ...outcomes]);
    }
  }
}
console.log(JSON.stringify(rows));
