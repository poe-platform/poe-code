import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['DisposableStack','AsyncDisposableStack'] as const)('retains %s disposal across one-step checkpoints',async kind=>{
 const source=`let log='';const stack=new ${kind}();stack.defer(()=>{log+='a'});stack.defer(()=>{log+='b'});await 0;${kind==='AsyncDisposableStack'?'await stack.disposeAsync()':'stack.dispose()'};return [log,stack.disposed]`,initial=run(source),expected={ok:true,returnValue:['ba',true]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['sync suppressed errors',`let log='';const a={},b={},s=new DisposableStack();s.defer(()=>{log+='a';throw a});s.defer(()=>{log+='b';throw b});await 0;try{s.dispose()}catch(e){return [e instanceof SuppressedError,e.error===a,e.suppressed===b,log,s.disposed]}`,[true,true,true,'ba',true]],
 ['sync reentrant disposal',`let log='';const s=new DisposableStack();s.defer(()=>{log+='a'});s.defer(()=>{log+='b';s.dispose();log+='c'});await 0;s.dispose();s.dispose();return log`,'bca'],
 ['sync moved resources',`let log='';const s=new DisposableStack();const v={};s.adopt(v,x=>{log+=x===v?'a':'wrong'});const t=s.move();await 0;t.dispose();return [log,s.disposed,t.disposed]`,['a',true,true]],
 ['captured sync method',`let log='';const s=new DisposableStack(),r={[Symbol.dispose](){log+='a'}};s.use(r);r[Symbol.dispose]=()=>{log+='wrong'};await 0;s[Symbol.dispose]();return log`,'a'],
 ['nested sync stack',`let log='';const a=new DisposableStack(),b=new DisposableStack();a.defer(()=>{log+='a'});b.defer(()=>{log+='b';a.dispose();log+='c'});await 0;b.dispose();return log`,'bac'],
 ['async suppressed errors',`let log='';const a={},b={},s=new AsyncDisposableStack();s.defer(async()=>{log+='a';throw a});s.defer(async()=>{log+='b';throw b});await 0;try{await s.disposeAsync()}catch(e){return [e instanceof SuppressedError,e.error===a,e.suppressed===b,log,s.disposed]}`,[true,true,true,'ba',true]],
 ['async synchronous fallback',`let log='';const s=new AsyncDisposableStack();s.defer(()=>{log+='a'});s.use({[Symbol.dispose](){log+='b';throw 7}});await 0;try{await s.disposeAsync()}catch(e){return [e,log,s.disposed]}`,[7,'ba',true]],
 ['async nullish entries',`let log='';const s=new AsyncDisposableStack();s.defer(()=>{log+='a'});s.use(null);s.use(undefined);await 0;await s.disposeAsync();return [log,s.disposed]`,['a',true]],
 ['async adopted resource',`let log='';const s=new AsyncDisposableStack(),v={};s.adopt(v,async x=>{log+=x===v?'a':'wrong'});await 0;await s[Symbol.asyncDispose]();return log`,'a'],
 ['async reentrant disposal',`let log='';const s=new AsyncDisposableStack();s.defer(()=>{log+='a'});s.defer(async()=>{log+='b';await s.disposeAsync();log+='c'});await 0;await s.disposeAsync();return log`,'bca'],
 ['await using cleanup',`let log='';await 0;{await using r={[Symbol.asyncDispose](){log+='a'}};log+='b'}return log`,'ba'],
 ['using cleanup',`let log='';await 0;{using r={[Symbol.dispose](){log+='a'}};log+='b'}return log`,'ba']
] as const)('retains %s at two-step boundaries',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['inside','between'] as const)('independently restores %s synchronous disposers',async where=>{
 const source=`let log='';const s=new DisposableStack();s.defer(()=>{log+='a'});s.defer(()=>{log+='b'});await 0;s.dispose();return log`,expected={ok:true,returnValue:'ba'},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<90;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation==='DisposableStack.dispose'&&(where==='inside'?f.call!==undefined:f.call===undefined)))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No matching disposer checkpoint');
});

it.each([
 ['top-level',`const log=[];await 0;await using r={[Symbol.asyncDispose](){log.push('dispose')}};log.push('body');return log`,['body','dispose']],
 ['for-of',`let log='';const values=[{[Symbol.asyncDispose](){log+='a'}},{[Symbol.asyncDispose](){log+='b'}}];await 0;for(await using r of values){log+='x'}return log`,'xaxb'],
 ['classic for',`let log='',i=0;await 0;for(await using r={[Symbol.asyncDispose](){log+='a'}};i<1;i++){log+='b'}return log`,'ba'],
 ['switch case block',`let log='';await 0;switch(1){case 1:{await using r={[Symbol.asyncDispose](){log+='a'}};log+='b'}}return log`,'ba'],
 ['thenable disposer',`let log='';await 0;{await using r={[Symbol.asyncDispose](){log+='a';return {get then(){log+='t';return resolve=>{log+='r';resolve()}}}}};log+='b'}return log`,'batr'],
 ['mixed synchronous scope resources',`let log='';await 0;{using a={[Symbol.dispose](){log+='a'}};await using b={[Symbol.asyncDispose](){log+='b'}};log+='c'}return log`,'cba'],
 ['suppressed scope errors',`let log='';await 0;try{await using a={[Symbol.asyncDispose](){log+='a';throw 'a'}};using b={[Symbol.dispose](){log+='b';throw 'b'}};throw 'body'}catch(e){return [log,e instanceof SuppressedError,e.error,e.suppressed instanceof SuppressedError,e.suppressed.error,e.suppressed.suppressed]}`,['ba',true,'a',true,'b','body']],
 ['nullish scope resource',`let log='';await 0;{using a={[Symbol.dispose](){log+='a'}};await using b=null;log+='b'}return log`,'ba'],
 ['async generator scope',`let log='';async function* f(){await using a={[Symbol.asyncDispose](){log+='a'}};yield 1;log+='b'}await 0;const g=f();const a=await g.next();const b=await g.next();return [a.value,b.done,log]`,[1,true,'ba']]
] as const)('retains %s await-using scope across one-step checkpoints',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([1,2])('retains synchronous function and generator cleanup at %s-step boundaries',async maxSteps=>{
 const source=`let log='';function f(){using r={[Symbol.dispose](){log+='d'}};log+='b';return 42}function* g(){using r={[Symbol.dispose](){log+='g'}};yield 1;log+='e'}await 0;const v=f(),it=g(),a=it.next(),b=it.next();return [v,a.value,b.done,log]`,initial=run(source),expected={ok:true,returnValue:[42,1,true,'bdeg']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('does not observe Promise constructor during synchronous using cleanup',async()=>{
 const source=`let log='';function f(){Object.defineProperty(Promise.prototype,'constructor',{configurable:true,get(){log+='C';return Promise}});using r={[Symbol.dispose](){log+='d'}};log+='b';return 42}const v=f();Object.defineProperty(Promise.prototype,'constructor',{configurable:true,value:Promise});return [v,log]`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[42,'bd']});
});

it('releases failed scope await preparation before a later checkpoint',async()=>{
 const source=`let log='',hold;try{{await using a={[Symbol.asyncDispose](){log+='a'}};hold=()=>a;log+='b';Object.defineProperty(Promise.prototype,'constructor',{configurable:true,get(){log+='C';throw 'ctor-err'}})}}catch(e){Object.defineProperty(Promise.prototype,'constructor',{configurable:true,value:Promise});await 0;return [log,e,typeof hold]}`;
 const initial=run(source),snapshot=JSON.parse(await dump(initial)),expected={ok:true,returnValue:['baC','ctor-err','function']};
 expect(await initial).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
