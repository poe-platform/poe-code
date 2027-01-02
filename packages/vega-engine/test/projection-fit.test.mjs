import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './projection-fit-reference.json' with {type:'json'};

test('projection fit requires an authored target and retains extent precedence on updates',async()=>{
  for(const name of ['fit-only','fit-both','size-update','extent-update']){
    const entry=fixture.cases.find(entry=>entry.name===name);
    const view=createVegaView(entry.spec);
    for(const state of entry.states){
      for(const [key,value]of Object.entries(state.signals))view.signal(key,value);
      const svg=new TextDecoder().decode(await view.render());
      for(const key of ['start','end','bounds'])assert.deepEqual(view.signal(key),state.expected[key],`${name}/${state.name}/${key}`);
      assert.ok(svg.includes(`d="${state.expected.path}"`),`${name}/${state.name}/path`);
    }
  }
});
