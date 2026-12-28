import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ['Set values','new Set().values()'],
  ['Map entries','new Map().entries()']
])('creates %s across one-step checkpoints',async(_name,expression)=>{
  const source=`const iterator=${expression};return typeof iterator.next;`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:'function'});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'function'});
});

it.each([
  ['set cursor and mutation',`const set=new Set([1,2]);const it=set.values();const first=it.next().value;set.delete(2);set.add(3);return [first,it.next().value,it.next().done];`,[1,3,true]],
  ['map keys and values',`const map=new Map([[1,2],[3,4]]);const keys=map.keys(),values=map.values();return [keys.next().value,values.next().value,keys.next().value,values.next().value];`,[1,2,3,4]],
  ['set iterator alias',`const set=new Set([7]);const it=set[Symbol.iterator]();return [set.keys===set.values,it[Symbol.iterator]()===it,it.next().value];`,[true,true,7]],
  ['map entry cursor',`const map=new Map([[1,2]]);const it=map.entries();return [it.next().value,it.next().done];`,[[1,2],true]],
  ['prototype identity after restore',`const first=new Set().values();const second=new Set().values();return [Object.getPrototypeOf(first)===Object.getPrototypeOf(second),first.next===second.next,Reflect.ownKeys(first).length];`,[true,true,0]],
  ['modified iterator prototype',`const first=new Map().entries();const proto=Object.getPrototypeOf(first);proto.extra=7;const second=new Map().entries();return [Object.getPrototypeOf(second)===proto,second.extra,second.next().done];`,[true,7,true]]
] as const)('preserves collection iterator %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
