import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './diverging-map-reference.json' with {type:'json'};

test('diverging maps use middle-based arithmetic and branch orientation', async () => {
  const failures = [];
  for (const c of fixture.cases) {
    const view = createVegaView({scales: [c.scale], signals: c.samples.map(([x], i) => ({name: 'm' + i, update: `scale('s',${x})`}))});
    await view.render();
    for (const [i, [x, expected]] of c.samples.entries()) {
      const actual = view.signal('m' + i);
      if (actual !== expected) failures.push({id: c.id, x, actual, expected});
    }
  }
  assert.deepEqual(failures, []);
});
