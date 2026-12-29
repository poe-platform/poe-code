import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','length','index','value','replacement-index','copy-length','copy-result','call','conversion','end'])('rejects inconsistent typed-array replacement progress: %s',change=>{
  const state:any={phase:'copy',length:3,index:1,replacementIndex:1,value:9,result:{kind:'ref',id:6}};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'},6:{kind:'typedarray',arrayType:'Uint8Array',length:3}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.with',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='phase')state.phase='fill';
  if(change==='length')state.length=4;
  if(change==='index')state.index=4;
  if(change==='value')state.value='9';
  if(change==='replacement-index')state.replacementIndex=-1;
  if(change==='copy-length')heap[6].length=2;
  if(change==='copy-result')delete state.result;
  if(change==='call')frame.call={callee:{kind:'ref',id:3},thisValue:3,args:{kind:'ref',id:4},frame:{kind:'ref',id:5}};
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  if(change==='end')state.end=3;
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});
