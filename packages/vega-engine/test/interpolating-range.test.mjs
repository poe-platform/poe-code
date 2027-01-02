import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './interpolating-range-reference.json' with {type:'json'};

test('interpolating range getters sample the interpolator independently of the domain',async()=>{
 const failures=[];
 for(const c of fixture.cases){
  const view=createVegaView({signals:[{name:'r',update:"range('s')"},{name:'fresh',update:"range('s')!==range('s')"},...fixture.inputs.map((x,i)=>({name:'m'+i,update:`scale('s',${x})`}))],scales:[c.scale]});
  await view.render();
  try{
   assert.deepEqual(view.signal('r'),c.range);
   assert.equal(view.signal('fresh'),true);
   for(const [i,expected] of c.mapped.entries())assert.deepEqual(view.signal('m'+i),c.mapExclusion?.index===i?c.mapExclusion.current:expected?.$undefined?undefined:expected,`${c.id} map(${fixture.inputs[i]})`);
  }catch(error){failures.push(c.id+': '+error.message)}
 }
 assert.deepEqual(failures,[]);
});

test('retained interpolating range arrays follow unchanged forced and equal-new scale pulses',async()=>{
 let view,previous;
 for(const frame of fixture.retained){
  if(frame.index===0){view=createVegaView(frame.spec);previous=undefined;}
  const step=frame.step;
  if(step.value||step.force)view.signal('input',step.value??view.signal('input'),{force:!!step.force});
  await view.render();const range=view.signal('r');
  assert.deepEqual(range,frame.reference,frame.id);
  if(frame.index)assert.equal(previous===range,frame.referenceSame,frame.id+' identity');
  previous=range;
 }
});
