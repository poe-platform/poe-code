import {expect,it} from 'vitest';
import {validateGuestHeapNode} from './guest-heap-validation.js';

it.each(['phase','negative','past-end','length','at-scan','scan-conversion','convert-index'])('rejects inconsistent typed-array search progress: %s',change=>{
  const progress:any={phase:'scan',length:3,index:0};
  const heap:Record<string,any>={1:{kind:'object',entries:progress},2:{kind:'object',entries:{}}};
  const frame:any={kind:'reflection-frame',operation:change==='past-end'?'TypedArray.lastIndexOf':'TypedArray.includes',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:2},state:{kind:'ref',id:1}};
  if(change==='convert-index')progress.phase='convert';
  expect(()=>validateGuestHeapNode(frame,heap,3)).not.toThrow();
  if(change==='phase')progress.phase='invalid';
  if(change==='negative')progress.index=-1;
  if(change==='past-end')progress.index=3;
  if(change==='length')progress.length=4;
  if(change==='at-scan')frame.operation='TypedArray.at';
  if(change==='scan-conversion')progress.conversion={kind:'ref',id:2};
  if(change==='convert-index')progress.index=1;
  expect(()=>validateGuestHeapNode(frame,heap,3)).toThrow();
});
