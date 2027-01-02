import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './color-constant-reference.json' with {type:'json'};

test('constant color channels retain upstream extrapolation and nonfinite behavior', async () => {
  const failures = [];
  for (const c of fixture.cases) {
    const view = createVegaView({scales: [c.scale], signals: c.samples.map(({input}, i) => ({
      name: 'm' + i,
      update: `scale('s',${input?.$number === 'Infinity' ? '1/0' : input?.$number === '-Infinity' ? '-1/0' : input?.$number === 'NaN' ? '0/0' : JSON.stringify(input)})`,
    }))});
    await view.render();
    for (const [i, {expected}] of c.samples.entries()) {
      const actual = view.signal('m' + i);
      const value = expected?.$undefined ? undefined : expected?.$number ? Number(expected.$number) : expected;
      if (!Object.is(actual, value)) failures.push({id: c.id, i, actual, expected});
    }
  }
  assert.deepEqual(failures, []);
});
