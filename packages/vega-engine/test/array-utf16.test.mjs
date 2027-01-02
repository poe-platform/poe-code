import assert from 'node:assert/strict';
import test from 'node:test';
import {createVegaView} from '../dist/index.js';
import fixture from './array-utf16-reference.json' with {type:'json'};

test('array string coercion preserves recorded UTF16 across retained evaluations',async()=>{
  const view=createVegaView({signals:[{name:'tick',value:0},...fixture.cases.map((entry,i)=>({name:'r'+i,update:`tick >= 0 ? (${entry.expression}) : null`}))]});
  for(const tick of [0,0,1]){
    view.signal('tick',tick);await view.render();
    for(let i=0;i<fixture.cases.length;i++)assert.equal(view.signal('r'+i),fixture.cases[i].expected,fixture.cases[i].expression);
  }
});

test('array coercion preserves cyclic and shared inputs without replacing them',async()=>{
  const view=createVegaView({signals:[{name:'input',value:[]},{name:'result',update:'toString(input)'}]});
  await view.render();
  const child=['\ud800'],shared=[child,child],cycle=['\ud800',null,'\udfff'];cycle[1]=cycle;
  const first=['\ud800',null],second=['\udfff',first];first[1]=second;
  const sparse=['\ud800'];sparse[3]=undefined;
  for(const [input,expected]of [[shared,'\ud800,\ud800'],[cycle,'\ud800,,\udfff'],[first,'\ud800,\udfff,'],[sparse,'\ud800,,,'],[shared,'\ud800,\ud800']]){
    view.signal('input',input);await view.render();assert.equal(view.signal('input'),input);assert.equal(view.signal('result'),expected);
  }
  assert.equal(shared[0],shared[1]);assert.equal(cycle[1],cycle);assert.equal(first[1],second);assert.equal(second[1],first);assert.equal(1 in sparse,false);assert.equal(3 in sparse,true);
});
