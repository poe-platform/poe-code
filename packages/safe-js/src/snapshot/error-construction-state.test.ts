import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','prototype','conversion','property','error'])('validates saved Error construction %s',change=>{
  const state:any={phase:'message',prototype:{kind:'ref',id:2}};
  const heap:Record<string,any>={1:{kind:'object',entries:state},2:{kind:'object',entries:{}}};
  const frame:any={kind:'reflection-frame',operation:'Error.create',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap,4)).not.toThrow();
  if(change==='phase')state.phase='invalid';
  if(change==='prototype')state.prototype=7;
  if(change==='conversion')state.conversion={kind:'ref',id:2};
  if(change==='property')state.property={kind:'ref',id:2};
  if(change==='error')state.error={kind:'ref',id:2};
  expect(()=>validateGuestHeapNode(frame,heap,4)).toThrow();
});
