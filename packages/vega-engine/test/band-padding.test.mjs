import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './band-padding-reference.json' with {type:'json'};
import steps from './band-step-reference.json' with {type:'json'};

test('band and point padding clamps survive retained changes while step ranges use authored values',async()=>{
  for(const [type,property,rangeKind]of [['band','padding','array'],['point','paddingOuter','step']]){
    const view=createVegaView({signals:[{name:'pad',value:-.25},{name:'positions',update:"[scale('x','a'),scale('x','b'),scale('x','c')]"},{name:'band',update:"bandwidth('x')"},{name:'stepSize',update:"abs(scale('x','b')-scale('x','a'))"},{name:'resolvedRange',update:"range('x')"}],scales:[{name:'x',type,domain:['a','b','c'],range:rangeKind==='array'?[13,214]:{step:30},[property]:{signal:'pad'}}]});
    for(const value of [-.25,1.25,1.25,-.25]){
      view.signal('pad',value);await view.render();
      const expected=fixture.cases.find(c=>c.name===`${type}-${property}-${value}-${rangeKind}`).expected;
      assert.deepEqual(view.signal('resolvedRange'),expected.resolvedRange);
      for(const key of ['positions','band','stepSize']){
        const actual=[view.signal(key)].flat(),values=[expected[key]].flat();
        assert.equal(actual.length,values.length);
        for(let i=0;i<values.length;i++)assert.ok(Math.abs(actual[i]-values[i])<1e-8,`${type}/${property}/${value}/${key}: ${actual[i]} != ${values[i]}`);
      }
    }
  }
});

test('authored band step ranges use padding before the scale geometry clamp',async()=>{
  for(const entry of steps.cases){
    const view=createVegaView(entry.spec);await view.render();
    assert.deepEqual(view.signal('resolvedRange'),entry.expected.resolvedRange,entry.name);
    for(const key of ['positions','band','stepSize']){
      const actual=[view.signal(key)].flat(),expected=[entry.expected[key]].flat();
      assert.equal(actual.length,expected.length);
      for(let i=0;i<expected.length;i++)assert.ok(Math.abs(actual[i]-expected[i])<1e-8,`${entry.name}/${key}: ${actual[i]} != ${expected[i]}`);
    }
  }
});
