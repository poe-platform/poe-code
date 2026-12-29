import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','length','index','width','middle','cursor','missing-call','items','scratch-alias','conversion','comparison'])('rejects inconsistent typed-array sort progress: %s',change=>{
  const state:any={phase:'compare',length:3,index:3,width:1,start:0,middle:1,end:2,left:0,right:1,output:0,items:{kind:'ref',id:6},scratch:{kind:'ref',id:7}};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'intrinsic',id:'["Number"]'},4:{kind:'array',items:[]},5:{kind:'guest-generator'},
    6:{kind:'typedarray',arrayType:'Uint8Array',length:3},7:{kind:'typedarray',arrayType:'Uint8Array',length:3}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.sort',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1},
    call:{callee:{kind:'ref',id:3},thisValue:{kind:'undefined'},args:{kind:'ref',id:4},frame:{kind:'ref',id:5}}};
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='length')state.length=4;
  if(change==='index')state.index=4;
  if(change==='width')state.width=3;
  if(change==='middle')state.middle=2;
  if(change==='cursor')state.left=1;
  if(change==='missing-call')delete frame.call;
  if(change==='items')state.items={kind:'ref',id:2};
  if(change==='scratch-alias')state.scratch=state.items;
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  if(change==='comparison')state.comparison=1;
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});

it.each(['output-end','left-end','right-end','missing-direction','copy-writeback','merge-alignment','merge-end','scratch-index'])('rejects inconsistent sort phase transition: %s',change=>{
  const state:any={phase:'write',length:3,index:3,width:1,start:0,middle:1,end:2,left:0,right:1,output:0,items:{kind:'ref',id:3},scratch:{kind:'ref',id:4},takeLeft:true};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}},3:{kind:'typedarray',arrayType:'Uint8Array',length:3},4:{kind:'typedarray',arrayType:'Uint8Array',length:3}};
  const frame:any={kind:'reflection-frame',operation:'TypedArray.sort',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  if(change==='copy-writeback'){state.phase='writeback';state.width=4;state.index=0;delete state.takeLeft;}
  if(change.startsWith('merge')){state.phase='merge';delete state.takeLeft;}
  if(change==='scratch-index'){state.phase='scratch';delete state.scratch;delete state.takeLeft;state.middle=state.end=state.right=0;}
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='output-end'){state.left=1;state.right=2;state.output=2;}
  if(change==='left-end'){state.left=1;state.output=1;}
  if(change==='right-end'){state.right=2;state.output=1;state.takeLeft=false;}
  if(change==='missing-direction')state.takeLeft=undefined;
  if(change==='copy-writeback')frame.operation='TypedArray.toSorted';
  if(change==='merge-alignment')state.start=1;
  if(change==='merge-end')state.start=6;
  if(change==='scratch-index')state.index=0;
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});
