import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains RegExp construction across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const pattern={toString(){log+='p';return 'a+'}},flags={toString(){log+='f';return 'g'}};await 0;const r=new RegExp(pattern,flags);return [r.source,r.flags,log]`,initial=run(source),expected={ok:true,returnValue:['a+','g','pf']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['(?<x>a)|(?<x>b)\\k<x>','u'],
 ['[[a-z]&&[^aeiou]]|[\\q{ab|c}--[d]]','v'],
 ['\\p{ASCII}\\u{1f600}\\uD83D\\uDE00','u'],
 ['\\2(a)(b)a{2,}b{4}c{bad}\\xZ\\uZ',''],
 ['(?im-s:(?<=a)(?!b).)[\\d-a]\\123\\8\\c_','']
])('restores grammar progress for %s',async(pattern,flags)=>{
 const source=`await 0;const r=new RegExp(${JSON.stringify(pattern)},${JSON.stringify(flags)});return [r.source,r.flags,r.lastIndex]`;
 const initial=run(source),expected={ok:true,returnValue:[pattern,flags,0]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<250;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:13})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('restores independently during compilation without repeating coercion or prototype hooks',async()=>{
 const source=`let log='';const p={toString(){log+='p';return '(?<x>a+)\\\\k<x>'}},f={toString(){log+='f';return 'u'}},proto={},T=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='t';return proto}return t[k]}});await 0;const r=Reflect.construct(RegExp,[p,f],T);return [Object.getPrototypeOf(r)===proto,log,r.lastIndex]`;
 const initial=run(source),expected={ok:true,returnValue:[true,'tpf',0]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(n=>n.kind==='reflection-frame'&&n.operation==='RegExp.create'&&heap[n.state.id]?.entries?.phase==='compile');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No compiler checkpoint');
});

it.each(['gg','uv','bad'])('preserves invalid flags %s and abrupt completion across slices',async flags=>{
 const source=`let calls=0;await 0;try{new RegExp({toString(){calls++;return 'a'}},${JSON.stringify(flags)})}catch(e){return [e instanceof SyntaxError,calls]}`;
 const initial=run(source),expected={ok:true,returnValue:[true,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('retains source escaping and observable flag getters across one-step slices',async()=>{
 const source=`let log='';const r=new RegExp('[/]\\n/😀');Object.defineProperty(r,'global',{get(){log+='g';return true}});await 0;return [r.source,r.flags,log]`;
 const initial=run(source),expected={ok:true,returnValue:['[/]\\n\\/😀','g','g']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
