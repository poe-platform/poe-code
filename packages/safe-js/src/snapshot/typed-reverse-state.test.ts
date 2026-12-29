import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','length','index','unexpected-call','unexpected-result','missing-copy','copy-length','copy-phase'])('rejects inconsistent typed-array reversal progress: %s',change=>{
  const state:any={phase:'reverse',length:3,index:0};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'},6:{kind:'typedarray',arrayType:'Uint8Array',length:3}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.reverse',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  if(['missing-copy','copy-length','copy-phase'].includes(change)){frame.operation='TypedArray.toReversed';state.phase='copy';state.result={kind:'ref',id:6};}
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='length')state.length=4;
  if(change==='index')state.index=2;
  if(change==='unexpected-call')frame.call={callee:{kind:'ref',id:3},thisValue:3,args:{kind:'ref',id:4},frame:{kind:'ref',id:5}};
  if(change==='unexpected-result')state.result={kind:'ref',id:6};
  if(change==='missing-copy')delete state.result;
  if(change==='copy-length')heap[6].length=2;
  if(change==='copy-phase')state.phase='reverse';
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});
