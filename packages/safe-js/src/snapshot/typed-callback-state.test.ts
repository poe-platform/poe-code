import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each([
  {method:'forEach',change:'negative'}, {method:'reduceRight',change:'past-end'},
  {method:'find',change:'missing-call'}, {method:'find',change:'string-element'},
  {method:'find',change:'object-element'}, {method:'forEach',change:'length-limit'}
])('rejects inconsistent TypedArray.$method state: $change',({method,change})=>{
  const calling=change==='missing-call'||change.endsWith('element');
  const heap:Record<string,any>={
    1:{kind:'object',entries:{phase:calling?'call':'next',index:0,length:2,...(method==='reduceRight'?{accumulator:0}:{}),...(calling?{element:1}:{})}},
    2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'}
  };
  const frame:any={kind:'reflection-frame',operation:`TypedArray.${method}`,phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1},
    ...(calling?{call:{callee:{kind:'ref',id:3},thisValue:{kind:'undefined'},args:{kind:'ref',id:4},frame:{kind:'ref',id:5}}}:{})};
  expect(()=>validateGuestHeapNode(frame,heap,2)).not.toThrow();
  if(change==='negative')heap[1].entries.index=-1;
  if(change==='past-end')heap[1].entries.index=2;
  if(change==='missing-call')delete frame.call;
  if(change==='string-element')heap[1].entries.element='invalid';
  if(change==='object-element')heap[1].entries.element={kind:'ref',id:2};
  if(change==='length-limit')heap[1].entries.length=3;
  expect(()=>validateGuestHeapNode(frame,heap,2)).toThrow();
});
