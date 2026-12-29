import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const dispose="(async function*(){})()[Symbol.asyncDispose]";

it.each(['get','call','promise-constructor'])("retains async iterator disposal %s across restore",async phase=>{
  const setup=phase==='get'?"const receiver={get return(){delete this.return;mark();return ()=>7}};":phase==='call'?"const receiver={return(){mark();return 7}};":"const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();return Promise}});const receiver={return(){return value}};";
  const source=setup+`return await ${dispose}.call(receiver);`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
    await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:undefined});
    expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:undefined});}
});

it('does not convert a disposal budget interruption into a guest exception',async()=>{
  const source=`async function* gen(){yield 1;}const proto=Object.getPrototypeOf(Object.getPrototypeOf(gen.prototype));
    const resource=Object.create(proto);resource.return=()=>{for(let i=0;i<10;i++){}return {done:true}};
    let caught=null;try{await using r=resource;}catch(e){caught=String(e)}return caught;`;
  const task=run(source,{budget:new Budget({maxSteps:35})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  const snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:null});
});

it('advances async iterator disposal through bounded budgets without repeating return',async()=>{
  const source=`const receiver={get return(){mark(1);return ()=>{mark(2);return {then(resolve){mark(3);resolve(7)}}}}};
    await ${dispose}.call(receiver);return 'done';`;
  const mark=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings:{mark},budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'done'});expect(mark.mock.calls.flat()).toEqual([1,2,3]);
});

it.each(['direct','using','stack'])("retains an async return method through %s disposal",async mode=>{
  const call=mode==='direct'?`await ${dispose}.call(receiver);`:mode==='using'?'{await using resource=receiver;}':'const stack=new AsyncDisposableStack();stack.use(receiver);await stack.disposeAsync();';
  const source=`let calls=0;const receiver={[Symbol.asyncDispose]:${dispose},async return(){calls++;await 0;mark();return 7}};${call}return calls;`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
    await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:1});
    expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:1});}
});

it('retains rejection identity and does not consult replaced intrinsic bindings',async()=>{
  const source=`const failure={};const receiver={return(){mark();throw failure}};
    const close=${dispose};Reflect.apply=()=>{throw 'wrong'};TypeError=()=>{throw 'wrong'};Promise=()=>{throw 'wrong'};
    try{await close.call(receiver)}catch(e){return e===failure}`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:true});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:true});}
});

it.each([
  ['{}',['done','tick1','tick2','tick3']],
  ['{return(){events.push("return");return 7}}',['return','tick1','done','tick2','tick3']],
  ['{return(){events.push("return");return Promise.resolve(7)}}',['return','tick1','done','tick2','tick3']],
  ['{return(){events.push("return");return {then(resolve){events.push("then");resolve(7)}}}}',['return','then','tick1','tick2','done','tick3']],
  ['{get return(){events.push("get");throw "failure"}}',['get','caught:failure','tick1','tick2','tick3']]
] as const)('preserves disposal job ordering for %s',async(receiver,expected)=>{
  const source=`const events=[];const pending=${dispose}.call(${receiver});pending.then(()=>events.push('done'),e=>events.push('caught:'+e));
    let tick=Promise.resolve();for(let i=1;i<=3;i++)tick=tick.then(()=>events.push('tick'+i));await tick;await pending.catch(()=>{});return events;`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
});

it('preserves async iterator cancellation across restore',async()=>{
  const source=`const events=[];const receiver={[Symbol.asyncDispose]:${dispose},async return(){await 0;events.push('closed')}};
    try{await using resource=receiver;await wait();}catch(e){events.push(e.name)}return events;`;
  const entered=Promise.withResolvers<void>();const controller=new AbortController();
  const original=run(source,{signal:controller.signal,bindings:{wait:()=>{entered.resolve();return new Promise(()=>{})}}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const waiting=Promise.withResolvers<void>();const restoredController=new AbortController();
    const restored=run(source,{snapshot,signal:restoredController.signal,bindings:{wait:()=>{waiting.resolve();return new Promise(()=>{})}}});
    await waiting.promise;restoredController.abort();
    await expect(restored).rejects.toMatchObject({name:'AbortError'});
  }finally{original.resume();controller.abort();await expect(original).rejects.toMatchObject({name:'AbortError'});}
});
