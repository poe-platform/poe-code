import assert from 'node:assert/strict';
import test from 'node:test';
import {createVegaView} from '../dist/index.js';
import fixture from './round-reference.json' with {type:'json'};

test('round preserves recorded half boundaries, large integers and signed zero',async()=>{
  const view=createVegaView({signals:[{name:'tick',value:0},...fixture.cases.map((entry,i)=>({name:'r'+i,update:`tick >= 0 ? (${entry.expression}) : null`}))]});
  for(const tick of [0,0,1]){
    view.signal('tick',tick);await view.render();
    for(let i=0;i<fixture.cases.length;i++)assert.equal(view.signal('r'+i),Number(fixture.cases[i].expected),fixture.cases[i].expression);
  }
});
