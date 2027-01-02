import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './typed-domain-reader-reference.json' with {type:'json'};

test('typed domain reader preserves existing sort, threshold, quantile and data-range outputs', async () => {
  for (const entry of fixture.cases) {
    const spec = structuredClone(entry.spec);
    spec.signals ??= [];
    spec.signals.push({name:'_domain',update:"domain('s')"},{name:'_range',update:"range('s')"});
    const view = createVegaView(spec);
    await view.render();
    assert.deepEqual(view.signal('_domain'),entry.expected.domain,entry.id);
    assert.deepEqual(view.signal('_range'),entry.expected.range,entry.id);
    await view.render();
    assert.deepEqual(view.signal('_domain'),entry.expected.domain,entry.id);
    assert.deepEqual(view.signal('_range'),entry.expected.range,entry.id);
  }
});
