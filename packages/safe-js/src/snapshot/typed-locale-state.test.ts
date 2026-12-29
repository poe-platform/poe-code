import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','length','index','text','element','method','missing-call','unexpected-part','unexpected-conversion','unexpected-property'])('rejects inconsistent typed-array locale progress: %s',change=>{
  const state:any={phase:'call',length:3,index:0,text:'',element:3,method:{kind:'ref',id:3}};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.toLocaleString',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1},
    call:{callee:{kind:'ref',id:3},thisValue:3,args:{kind:'ref',id:4},frame:{kind:'ref',id:5}}};
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='length')state.length=4;
  if(change==='index')state.index=3;
  if(change==='text')state.text=0;
  if(change==='element')state.element='3';
  if(change==='method')state.method=3;
  if(change==='missing-call')delete frame.call;
  if(change==='unexpected-part')state.part='3';
  if(change==='unexpected-conversion')state.conversion={kind:'ref',id:2};
  if(change==='unexpected-property')state.property={kind:'ref',id:2};
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});

it.each(['object','call','conversion'])('rejects invalid saved locale primitive: %s',change=>{
  const state:any={phase:'string',length:1,index:0,text:'',element:1,value:2};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.toLocaleString',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='object')state.value={kind:'ref',id:2};
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  if(change==='call')frame.call={callee:{kind:'ref',id:3},thisValue:3,args:{kind:'ref',id:4},frame:{kind:'ref',id:5}};
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});
