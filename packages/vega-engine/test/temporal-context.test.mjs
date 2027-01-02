import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './temporal-context-reference.json' with {type:'json'};

const tag=value=>Array.isArray(value)?value.map(tag):value instanceof Date?{date:Number.isNaN(+value)?'NaN':+value}:typeof value==='number'?{number:Object.is(value,-0)?'-0':Number.isFinite(value)?value:String(value)}:value;

test('temporal scale domain and inverse retain Date types and exact recorded values',async()=>{
 const failures=[];
 for(const c of fixture.cases){
  const view=createVegaView({signals:[{name:'d',update:"domain('s')"},{name:'fresh',update:"domain('s')[0]===domain('s')[0]"},...fixture.inputs.map((input,i)=>({name:'v'+i,update:`invert('s',${input})`}))],scales:[c.scale]});
  await view.render();
  try{
   assert.deepEqual(tag(view.signal('d')),c.domain);
   assert.equal(view.signal('fresh'),c.fresh);
   for(let i=0;i<fixture.inputs.length;i++)assert.deepEqual(tag(view.signal('v'+i)),c.expected[i],c.id+'/'+fixture.inputs[i]);
  }catch(error){failures.push(c.id+': '+error.message)}
 }
 assert.deepEqual(failures,[]);
});

for(const c of fixture.retained)test(`retained ${c.kind} domain and inverse preserve inputs and Date graph restoration`,async()=>{
 const view=createVegaView(c.spec);
 let previous;
 for(const frame of c.frames){
  if(frame.domain)view.signal('d',frame.domain);else if(frame.force)view.signal('d',view.signal('d'),{force:true});
  const d=view.signal('d'),p=view.signal('p');
  const bytes=await view.render();
  if(previous){assert.equal(view.signal('d'),d);assert.equal(view.signal('p'),p)}
  const domain=view.signal('domain'),inverse=view.signal('inverse');
  assert.deepEqual({domain:tag(domain),inverse:tag(inverse)},frame.expected);
  if(previous)assert.deepEqual({domain:previous.domain===domain,inverse:previous.inverse===inverse},frame.retainedResult);
  const restored=createVegaView(c.spec,{state:view.getState()});
  assert.deepEqual(await restored.render(),bytes);
  assert.deepEqual({domain:tag(restored.signal('domain')),inverse:tag(restored.signal('inverse'))},frame.expected);
  assert.deepEqual(await view.render({force:true}),bytes);
  previous={domain,inverse};
 }
});
