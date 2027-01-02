import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './inverse-range-reference.json' with {type:'json'};

test('continuous inverse ranges preserve recorded pair ordering and missing values', async () => {
  const failures = [];
  for (const entry of fixture.cases) {
    const view = createVegaView({scales:[entry.scale], signals:[
      {name:'tick',value:0}, {name:'r',update:`tick >= 0 ? invert('s',${entry.input}) : null`}
    ]});
    for (const [tick,force] of [[0,false],[0,true],[1,false]]) {
      view.signal('tick',tick,{force});
      await view.render();
      const actual = view.signal('r'), expected = entry.expected.map(Number);
      if (!Array.isArray(actual) || actual.length !== 2 || !actual.every((v,i) =>
        typeof v === 'number' && (Object.is(v,expected[i]) || Number.isFinite(v) && Number.isFinite(expected[i])
          && v !== 0 && expected[i] !== 0 && Math.abs(v-expected[i]) <= 1e-10*Math.max(1,Math.abs(expected[i]))))) {
        failures.push({id:entry.id,tick,force,actual,expected});
      }
    }
  }
  assert.deepEqual(failures,[]);
});

test('retained inverse range inputs preserve holes, cycles, aliases and recover with new inputs', async () => {
  const view = createVegaView({scales:[fixture.cases[0].scale], signals:[
    {name:'input',value:[25,75]}, {name:'r',update:"invert('s',input)"}
  ]});
  const cycle = {}; cycle.self = cycle;
  const arrayCycle = []; arrayCycle.push(arrayCycle);
  const hole = []; hole[1] = 25;
  const shared = [25];
  for (const [input,expected] of [
    [[25,75],[3.5,6.5]], [[75,25,cycle],[3.5,6.5]], [[cycle,25],[NaN,3.5]],
    [[arrayCycle,25],[2,3.5]], [hole,[NaN,3.5]], [[shared,shared],[3.5,3.5]],
    [[75,25,undefined],[3.5,6.5]], [[25,75],[3.5,6.5]]
  ]) {
    view.signal('input',input); await view.render();
    const retained = view.signal('input');
    assert.deepEqual(view.signal('r'),expected);
    view.signal('input',retained,{force:true}); await view.render();
    assert.equal(view.signal('input'),retained);
    assert.deepEqual(view.signal('r'),expected);
    if (input === hole) assert.equal(0 in retained,false);
    if (input[0] === cycle) assert.equal(retained[0].self,retained[0]);
    if (input[2] === cycle) assert.equal(retained[2].self,retained[2]);
    if (input[0] === arrayCycle) assert.equal(retained[0][0],retained[0]);
    if (input[0] === shared) assert.equal(retained[0],retained[1]);
  }
});
