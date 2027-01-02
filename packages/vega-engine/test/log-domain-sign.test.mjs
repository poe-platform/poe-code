import assert from 'node:assert/strict';
import test from 'node:test';
import {createVegaView} from '../dist/index.js';

test('log scales choose reflection from the domain sign across retained updates', async () => {
  const view = createVegaView({
    signals: [{name:'d',value:[1,100]}, {name:'x',value:10}, {name:'r',update:"scale('s',x)"}],
    scales: [{name:'s',type:'log',domain:{signal:'d'},range:[0,100]}],
  });
  for (const domain of [[1,100],[100,1],[-100,-1],[-1,-100]]) {
    view.signal('d',domain);
    for (const input of [10,-10,10]) {
      view.signal('x',input);
      await view.render();
      const expected = (domain[0] < 0) === (input < 0) ? 50 : NaN;
      assert.equal(view.signal('r'),expected,`${domain}: ${input}`);
    }
  }
});
