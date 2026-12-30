import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','index','offset','bounds','length','source','current','property','conversion','copy','cost','call'])('rejects inconsistent typed-array set progress: %s',change=>{
  const state:any={phase:'step',index:1,offset:1,targetLength:4,length:2,source:{kind:'ref',id:2}};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'},6:{kind:'typedarray',arrayType:'Uint8Array',length:2}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.set',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap,4)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='index')state.index=3;
  if(change==='offset')state.offset=-1;
  if(change==='bounds')state.targetLength=1;
  if(change==='length')delete state.length;
  if(change==='source')delete state.source;
  if(change==='current')state.current=7;
  if(change==='property')state.property={kind:'ref',id:2};
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  if(change==='copy')state.copy={kind:'ref',id:6};
  if(change==='cost')state.cost={kind:'ref',id:2};
  if(change==='call')frame.call={callee:{kind:'ref',id:3},thisValue:3,args:{kind:'ref',id:4},frame:{kind:'ref',id:5}};
  expect(()=>validateGuestHeapNode(frame,heap,4)).toThrow();
});
