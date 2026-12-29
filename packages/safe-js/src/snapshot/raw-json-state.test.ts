import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['outer-conversion','negative-index','string-index','invalid-phase'])("rejects inconsistent raw JSON conversion: %s",kind=>{
  const heap:Record<string,any>={1:{kind:'object',entries:{phase:'text',index:0,conversion:{kind:'ref',id:3}}},2:{kind:'object',entries:{}},
    3:{kind:'object',entries:{phase:'ordinary-get',index:0,hook:{kind:'undefined'}}}};
  const frame:Record<string,any>={kind:'reflection-frame',operation:'JSON.rawJSON',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap)).not.toThrow();
  if(kind==='outer-conversion')frame.conversion={phase:'exotic-get',index:0,hook:{kind:'undefined'}};
  if(kind==='negative-index')heap[3].entries.index=-1;
  if(kind==='string-index')heap[3].entries.index='0';
  if(kind==='invalid-phase')heap[3].entries.phase='unknown';
  expect(()=>validateGuestHeapNode(frame,heap)).toThrow();
});
