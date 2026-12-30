import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','length','target','start','end','direction','remaining','cursor','call','conversion'])('rejects inconsistent typed-array copyWithin progress: %s',change=>{
  const state:any={phase:'copy',length:4,target:1,start:0,end:3,from:2,to:3,remaining:3,direction:-1};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.copyWithin',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap,4)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='length')state.length=5;
  if(change==='target')state.target=5;
  if(change==='start')delete state.start;
  if(change==='end')state.end=5;
  if(change==='direction')state.direction=0;
  if(change==='remaining')state.remaining=40;
  if(change==='cursor')state.from=1;
  if(change==='call')frame.call={callee:{kind:'ref',id:3},thisValue:3,args:{kind:'ref',id:4},frame:{kind:'ref',id:5}};
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  expect(()=>validateGuestHeapNode(frame,heap,4)).toThrow();
});
