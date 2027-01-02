import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './scale-inverse-reference.json' with {type:'json'};

test('retained continuous inverse interpolation preserves nonfinite arithmetic before clamp',async()=>{
  const failures=[];
  for(const entry of fixture.cases){
    const view=createVegaView({
      scales:[entry.scale],
      signals:[{name:'tick',value:0},...fixture.inputs.map((input,i)=>({name:'r'+i,update:`tick >= 0 ? invert('s',${input.expr}) : null`}))]
    });
    for(const tick of [0,0,1]){
      view.signal('tick',tick);await view.render();
      for(let i=0;i<fixture.inputs.length;i++){
        const actual=view.signal('r'+i),expected=Number(entry.expected[i]);
        if(!(Object.is(actual,expected)||actual===expected||Number.isFinite(actual)&&Number.isFinite(expected)&&Math.abs(actual-expected)<=1e-10*Math.max(1,Math.abs(expected))))
          failures.push(`${entry.name}/${tick}/${fixture.inputs[i].expr}: ${actual} != ${expected}`);
      }
    }
  }
  assert.deepEqual(failures,[]);
});
