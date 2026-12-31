import {expect,it} from "vitest";
import {validateGuestHeapNode} from "./guest-heap-validation.js";

it.each(['propertySize','seen','quote','converted-key','text-type','text-phase'])("rejects inconsistent JSON.stringify %s progress",kind=>{
  const heap:Record<string,any>={
    1:{kind:'object',entries:{phase:'init',index:0,gap:'',propertySize:0,walkers:{kind:'ref',id:2}}},
    2:{kind:'array',items:[]},3:{kind:'array',items:['a']},4:{kind:'set',values:['a']},
    5:{kind:'object',entries:{phase:'quote',holder:{kind:'ref',id:6},key:'',indent:'',index:0,value:'abcd'}},
    6:{kind:'object',entries:{'':'abcd'}},7:{kind:'object',entries:{text:'abcd',index:1,length:3}}
  };
  const progress=heap[1].entries;
  if(kind==='seen')Object.assign(progress,{phase:'list-next',index:1,length:2,propertyList:{kind:'ref',id:3},seen:{kind:'ref',id:4},propertySize:3});
  if(kind==='converted-key')Object.assign(progress,{phase:'list-add',index:1,length:2,propertyList:{kind:'ref',id:3},seen:{kind:'ref',id:4},propertySize:3,value:'b'});
  if(kind.startsWith('text-'))Object.assign(progress,{phase:'list-convert',index:1,length:2,propertyList:{kind:'ref',id:3},seen:{kind:'ref',id:4},propertySize:3,value:1e20,text:'100000000000000000000'});
  if(kind==='quote'){Object.assign(progress,{phase:'walk',quote:{kind:'ref',id:7}});heap[2].items=[{kind:'ref',id:5}];}
  const frame={kind:'reflection-frame',operation:'JSON.stringify',phase:'key',key:{kind:'undefined'},property:{kind:'ref',id:6},state:{kind:'ref',id:1}};
  expect(()=>validateGuestHeapNode(frame,heap)).not.toThrow();
  if(kind==='propertySize')progress.propertySize=999;
  if(kind==='seen')heap[4].values=['b'];
  if(kind==='quote')heap[7].entries.text='changed';
  if(kind==='converted-key')progress.value=2;
  if(kind==='text-type')progress.text=2;
  if(kind==='text-phase')progress.phase='list-next';
  expect(()=>validateGuestHeapNode(frame,heap)).toThrow();
});
