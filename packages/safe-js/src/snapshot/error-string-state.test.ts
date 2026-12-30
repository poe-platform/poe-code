import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','name','value','conversion','property'])('validates saved Error.toString %s',change=>{
  const state:any={phase:'message-string',name:'Error',value:'message'};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}}};
  const frame:any={kind:'reflection-frame',operation:'Error.toString',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap,4)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='name')state.name=7;
  if(change==='value')delete state.value;
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  if(change==='property')state.property={kind:'ref',id:2};
  expect(()=>validateGuestHeapNode(frame,heap,4)).toThrow();
});
