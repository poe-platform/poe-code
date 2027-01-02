import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createVegaView} from '../dist/index.js';

const fixture=JSON.parse(await readFile(new URL('./tooltip-reference.json',import.meta.url),'utf8'));
function spec(){
  const spec=structuredClone(fixture.timing);
  for(const signal of spec.signals)delete signal.bind;
  spec.signals.find(s=>s.name==='cursor').on=[{events:'pointermove',update:"event.shiftKey ? 'crosshair' : 'wait'"}];
  spec.signals.find(s=>s.name==='fail').on=[{events:'pointermove',update:'event.shiftKey'}];
  spec.signals.push({name:'selected',value:null,on:[{events:'pointermove',update:'event.item'}]});
  spec.marks[0].encode.enter={self:{signal:'item'}};
  return spec;
}
const move=shiftKey=>({type:'pointermove',inView:true,item:{id:'$/0:0',scope:'$'},shiftKey});
const error='Cannot access property of null or undefined';

test('accepted failed pulses publish current aliases and root signals before rejection without replay',async()=>{
  const view=createVegaView(spec());await view.render();await view.dispatch(move(false));
  const held=view.signal('selected');assert.equal(held.self,held);
  await assert.rejects(view.dispatch(move(true)),e=>e.message===error);
  assert.equal(view.signal('cursor'),'crosshair');assert.equal(view.signal('tick'),2);
  assert.equal(view.signal('selected'),held);assert.equal(held.self,held);assert.equal(held.tooltip,'tip-2');
  await assert.rejects(view.dispatch(move(true)),e=>e.message===error);
  assert.equal(view.signal('tick'),3);assert.equal(held.tooltip,'tip-3');
  view.signal('fail',false);await view.render();
  assert.equal(view.signal('tick'),3);assert.equal(view.signal('selected'),held);
});

test('failed resumed pulses preserve host edits, newer setters and aliases across a resource wait',async()=>{
  const source=spec();source.signals.push({name:'url',value:'a',on:[{events:'pointermove',update:"event.shiftKey ? 'b' : 'a'"}]},{name:'next',value:0},{name:'obj',value:{x:1}});
  source.data=[{name:'rows',url:{signal:'url'}}];
  let release,started;const waiting=new Promise(resolve=>{started=resolve;});
  const view=createVegaView(source,{readFile:async path=>{if(path==='/b'){started();await new Promise(resolve=>{release=resolve;});}return new TextEncoder().encode('[]');}});
  await view.render();await view.dispatch(move(false));const obj=view.signal('obj'),held=view.signal('selected');
  const pending=view.dispatch(move(true));await waiting;
  obj.x=9;obj.self=obj;view.signal('next',7);
  release();await assert.rejects(pending,e=>e.message===error);
  assert.equal(held.tooltip,'tip-2');assert.equal(view.signal('selected'),held);
  assert.equal(view.signal('next'),7);assert.equal(view.signal('obj'),obj);assert.equal(obj.self,obj);assert.equal(obj.x,9);
  view.signal('fail',false);await view.render();
  assert.equal(view.signal('next'),7);assert.equal(view.signal('tick'),2);assert.equal(view.signal('obj'),obj);
});

test('failure metadata copies are optional under the joint error and diagnostic byte cap',async()=>{
  const source=await readFile(new URL('../src/index.js',import.meta.url),'utf8');
  const execute=new Function('return ('+source.slice(source.indexOf('function execute('),source.indexOf('/** Render through'))+');')();
  const original=new TextEncoder().encode(error),snapshot=new TextEncoder().encode('{"remainingOperations":1}');
  for(const [extra,diagnostic,expected]of [[snapshot.length,0,true],[snapshot.length-1,0,false],[snapshot.length,1,false]]){
    const memory={buffer:new ArrayBuffer(4096)},freed=[];let syncReads=0;
    new Uint8Array(memory.buffer,1024,original.length).set(original);new Uint8Array(memory.buffer,2048,snapshot.length).set(snapshot);
    const runtime={boundary:{check(){},diagnosticBytes:diagnostic},instance:{exports:{memory,vega_alloc:()=>0,vega_render:()=>1,vega_input_accepted:()=>1,vega_response_status:()=>1,vega_response_length:()=>original.length,vega_response_data:()=>1024,vega_response_sync_length:()=>snapshot.length,vega_response_sync_data:()=>{syncReads++;return 2048;},vega_response_free:pointer=>freed.push(pointer),vega_free:()=>freed.push('input')}}};
    const response=execute(runtime,{}, {maxInputBytes:1000,maxOutputBytes:original.length+extra});
    assert.equal(response.status,1);assert.equal(new TextDecoder().decode(response.bytes),error);
    assert.equal(syncReads,Number(expected));assert.equal(Boolean(response.sync),expected);if(expected)assert.deepEqual(response.sync,snapshot);
    assert.deepEqual(freed,[1,'input']);assert.equal(runtime.inputAccepted,true);
  }
});

test('recovery resource accounting distinguishes official cancellation from snapshot refusal',async()=>{
  const source=await readFile(new URL('../src/index.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('  const resourceWork=count=>{')+'  const resourceWork='.length,source.indexOf('  const reconcileImages='));
  const accounting=new Function('check','limits','boundary','return '+body);
  const reason=Error('official stop'),boundary={};
  const stopped=accounting(()=>{throw reason;},{maxOperations:10},boundary);
  assert.throws(()=>stopped(1),e=>e===reason);assert.equal(boundary.failed,true);assert.equal(boundary.error,reason);
  const refused={},limited=accounting(()=>{},{maxOperations:0},refused);
  assert.throws(()=>limited(1),/resource operation limit/);assert.equal(refused.failed,undefined);
});
