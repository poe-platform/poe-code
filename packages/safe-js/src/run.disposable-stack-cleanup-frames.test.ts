import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each(['use','adopt','defer'])('retains cleanup progress and suppressed errors through %s',async method=>{
  const callback=`function(value){events.push(${method==='use'?"this===resource?'current':'wrong receiver'":method==='adopt'?"value===resource?'current':'wrong value'":"'current'"});mark();throw 'current';}`;
  const source=`const events=[];const stack=new DisposableStack();const resource=${method==='use'?`{[Symbol.dispose]:${callback}}`:'{}'};
    stack.defer(()=>{events.push('last');throw 'last';});
    stack.${method}(${method==='use'?'resource':method==='adopt'?'resource,'+callback:callback});
    stack.defer(()=>{events.push('prior');throw 'prior';});
    try{stack.dispose();}catch(e){return [events,stack.disposed,e instanceof SuppressedError,e.error,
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
  const source=`const events=[];const stack=new DisposableStack();stack.defer(()=>events.push('last'));
    stack.defer(()=>{events.push(stack.dispose());mark(1);events.push('between');mark(2);events.push('finished');});
    stack.dispose();return events;`;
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

it.each(['current','failed'])('rejects inconsistent saved cleanup %s',async field=>{
  const source='const stack=new DisposableStack();stack.defer(()=>{mark();return 1;});stack.dispose();';
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing cleanup checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true});}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==='reflection-frame'&&node.operation==='DisposableStack.dispose') as any;
  const progress=snapshot.heap[frame.state.id].entries;
  if(field==='current')delete progress.current;else progress.failed='yes';
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated cleanup');}}}))
    .rejects.toMatchObject({name:'SnapshotValidationError'});
});

it.each(['construct','getter','method','receiver','args','missing','alias','swap'])(
  'rejects inconsistent cleanup invocation ownership (%s)',async kind=>{
    const source=`const other=new DisposableStack();other.dispose();const stack=new DisposableStack();
      stack.use({[Symbol.dispose](){mark();return 1;}});stack.dispose();return other.disposed;`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing cleanup checkpoint');})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
    const nodes=Object.values(snapshot.heap) as any[];
    const active=nodes.find(node=>node.kind==='disposable-stack'&&node.cleanup!==undefined);
    const idle=nodes.find(node=>node.kind==='disposable-stack'&&node.cleanup===undefined);
    const frame=snapshot.heap[active.cleanup.id];
    const current=snapshot.heap[snapshot.heap[frame.state.id].entries.current.id].entries;
    if(kind==='construct'||kind==='getter')frame.call[kind]=true;
    else if(kind==='method')current.method={kind:'ref',id:Number(Object.entries(snapshot.heap).find(([,node]:any)=>node.kind==='intrinsic'&&node.id==='["Object"]')![0])};
    else if(kind==='receiver')current.receiver=17;
    else if(kind==='args')snapshot.heap[current.args.id].items.push(1);
    else{
      if(kind!=='missing')idle.cleanup=active.cleanup;
      if(kind!=='alias')delete active.cleanup;
    }
    await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated cleanup');}}}))
      .rejects.toMatchObject({name:'SnapshotValidationError'});
  });

it('resumes cleanup inside a disposal-method getter and then resumes acquisition',async()=>{
  const source=`const events=[];const stack=new DisposableStack();stack.defer(()=>{events.push('dispose');mark(1);events.push('done');});
    stack.use({get [Symbol.dispose](){events.push('get');stack.dispose();mark(2);return ()=>events.push('late');}});
    stack.dispose();return events;`;
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve();},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing nested cleanup checkpoint');})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:['get','dispose','done']});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated nested cleanup');}}}))
    .toMatchObject({ok:true,returnValue:['get','dispose','done']});
});
