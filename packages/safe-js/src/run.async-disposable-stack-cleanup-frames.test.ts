import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each(['async','then'])('resumes initial async cleanup inside its %s call',async kind=>{
  const method=kind==='then'
    ?`events.push('dispose');return {get then(){events.push('then');mark();return resolve=>{events.push('resolve');resolve();};}};`
    :`events.push('dispose');mark();events.push('finish');`;
  const source=`const events=[];const stack=new AsyncDisposableStack();stack.use({[Symbol.asyncDispose](){${method}}});
    events.push('body');await stack.disposeAsync();events.push('after');return events;`;
  const expected=kind==='then'?['body','dispose','then','resolve','after']:['body','dispose','finish','after'];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing cleanup checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated cleanup');}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(['use','adopt','defer'])('retains cleanup progress and suppressed errors through %s',async method=>{
  const callback=`function(value){events.push(${method==='use'?"this===resource?'current':'wrong receiver'":method==='adopt'?"value===resource?'current':'wrong value'":"'current'"});mark();throw 'current';}`;
  const source=`const events=[];const stack=new AsyncDisposableStack();const resource=${method==='use'?`{[Symbol.asyncDispose]:${callback}}`:'{}'};
    stack.defer(()=>{events.push('last');throw 'last';});
    stack.${method}(${method==='use'?'resource':method==='adopt'?'resource,'+callback:callback});
    stack.defer(()=>{events.push('prior');throw 'prior';});
    try{await stack.disposeAsync();}catch(e){return [events,stack.disposed,e instanceof SuppressedError,e.error,
      e.suppressed instanceof SuppressedError,e.suppressed.error,e.suppressed.suppressed];}`;
  const expected=[['prior','current','last'],true,true,'last',true,'current','prior'];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing disposer checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated disposer');}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it('resumes successive checkpoints and reentrant disposal in a single disposer',async()=>{
  const source=`const events=[];const stack=new AsyncDisposableStack();stack.defer(()=>events.push('last'));
    stack.defer(async()=>{events.push(await stack.disposeAsync());mark(1);events.push('between');mark(2);events.push('finished');});
    await stack.disposeAsync();return events;`;
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve();},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing disposer checkpoint');})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[undefined,'between','finished','last']});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated disposer');}}}))
    .toMatchObject({ok:true,returnValue:[undefined,'between','finished','last']});
});


it.each([false,true])('resumes a later disposer promise getter (throws=%s)',async throws=>{
  const source=`const events=[];const stack=new AsyncDisposableStack();
    stack.defer(()=>events.push('last'));
    stack.defer(()=>({get then(){events.push('get');mark(1);events.push('between');mark(2);${throws?"throw 'bad';":"return resolve=>{events.push('resolve');resolve()};"}}}));
    stack.defer(()=>events.push('first'));
    try{await stack.disposeAsync()}catch(e){events.push(e)}return events;`;
  const expected=['first','get','between',...(throws?[]:['resolve']),'last',...(throws?['bad']:[])];
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve()},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing getter checkpoint')})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution))}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected})}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated getter')}}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(['method','receiver','args','construct','getter','preparation'])(
  'rejects inconsistent active async cleanup %s',async kind=>{
    const source=`const stack=new AsyncDisposableStack();stack.use({[Symbol.asyncDispose](){mark();return 1}});await stack.disposeAsync();`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing cleanup checkpoint')})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution))}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true})}
    const cleanup=Object.values(snapshot.heap).find((node:any)=>node.kind==='async-cleanup'&&node.current!==undefined) as any;
    const frame=snapshot.heap[cleanup.frame.id];
    const current=snapshot.heap[cleanup.current.id].entries;
    if(kind==='method')current.method={kind:'ref',id:Number(Object.entries(snapshot.heap).find(([,node]:any)=>node.kind==='intrinsic'&&node.id==='["Object"]')![0])};
    else if(kind==='receiver')current.receiver=17;
    else if(kind==='args')snapshot.heap[current.args.id].items.push(1);
    else if(kind==='construct'||kind==='getter')frame.call[kind]=true;
    else{delete cleanup.current;cleanup.phase='waiting';cleanup.preparation=cleanup.frame;}
    await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated cleanup')}}})).rejects.toMatchObject({name:'SnapshotValidationError'});
  });

it.each(['callDepth','dataSize'] as const)('keeps %s exhaustion fatal in the initial disposal prefix',async kind=>{
  const {Budget}=await import('./interp/budget.js');
  const source=`const stack=new AsyncDisposableStack();function recurse(n){return 1+recurse(n+1)};
    stack.defer(()=>{${kind==='callDepth'?'recurse(0)':'new Array(10000).fill("x")'}});
    try{await stack.disposeAsync()}catch(e){return 'caught'}return 'finished';`;
  await expect(run(source,{budget:new Budget(kind==='callDepth'?{maxCallDepth:20}:{dataSize:10000})}))
    .rejects.toMatchObject({name:'SandboxError',code:'budgetExceeded',budget:kind});
});

it.each(['preparation-tail','current-generation','preparation-generation'])(
  'rejects an impossible active cleanup transition (%s)',async kind=>{
    const preparation=kind!=='current-generation';
    const source=`const stack=new AsyncDisposableStack();stack.defer(()=>${preparation
      ?`({get then(){mark();return resolve=>resolve()}})`:`{mark();return 1}`});stack.defer(()=>1);await stack.disposeAsync();`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing cleanup checkpoint')})]);
    await execution.pause();let snapshot;
    try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
    expect(await execution).toMatchObject({ok:true});
    const cleanupEntry=Object.entries(snapshot.heap).find(([,node]:any)=>node.kind==='async-cleanup'&&node.frame!==undefined)!;
    const cleanup=cleanupEntry[1] as any;
    if(kind==='preparation-tail')snapshot.heap[cleanup.frame.id].call.tail=true;
    else{
      const reaction=Object.values(snapshot.heap).find((node:any)=>node.kind==='promise-reaction'&&node.call?.frame?.id===cleanup.frame.id) as any;
      snapshot.heap[reaction.call.callee.id].generation=0;
    }
    await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated cleanup')}}})).rejects.toMatchObject({name:'SnapshotValidationError'});
  });
