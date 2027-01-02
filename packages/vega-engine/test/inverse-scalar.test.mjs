import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './inverse-scalar-reference.json' with {type:'json'};

test('scalar inverse preserves runtime coercion through retained updates',async()=>{
  const failures=[];
  for(const entry of fixture.cases){
    const view=createVegaView({scales:[entry.scale],signals:[{name:'tick',value:0},...fixture.inputs.map((source,i)=>({name:'r'+i,update:`tick>=0 ? invert('s',${source}) : null`}))]});
    for(const tick of [0,0,1]){
      view.signal('tick',tick);await view.render();
      for(let i=0;i<fixture.inputs.length;i++){
        const actual=view.signal('r'+i),expected=Number(entry.expected[i]);
        if(!(actual===expected||Number.isNaN(actual)&&Number.isNaN(expected)||Number.isFinite(actual)&&Number.isFinite(expected)&&Math.abs(actual-expected)<=1e-10*Math.max(1,Math.abs(expected))))failures.push(`${entry.name}/${tick}/${fixture.inputs[i]}: ${actual} != ${expected}`);
      }
    }
  }
  assert.deepEqual(failures,[]);
});

test('scalar inverse does not serialize cyclic input and distinguishes omitted from null',async()=>{
  const view=createVegaView({scales:[fixture.cases[0].scale],signals:[{name:'input',value:{}},{name:'r',update:"invert('s',input)"},{name:'omitted',update:"invert('s')"}]});
  const cycle={};cycle.self=cycle;
  for(const [input,expected]of [[{},NaN],[cycle,NaN],[undefined,NaN],[null,2],['25',3.5]]){
    view.signal('input',input);await view.render();
    assert.equal(view.signal('r'),expected);
    assert.equal(view.signal('omitted'),NaN);
    if(input===cycle)assert.equal(view.signal('input').self,view.signal('input'));
  }
});
