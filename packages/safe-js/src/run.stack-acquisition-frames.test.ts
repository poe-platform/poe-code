import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each(['sync','async','fallback'].flatMap(hint=>['getter','proxy'].map(kind=>({hint,kind}))))(
  'resumes $hint stack disposal-method acquisition through a $kind',async({hint,kind})=>{
    const async=hint!=='sync';
    const key=hint==='async'?'asyncDispose':'dispose';
    const target=kind==='getter'
      ?`{get [Symbol.${key}](){events.push('get');delete this[Symbol.${key}];mark();return function(){events.push(this===resource?'dispose':'wrong receiver');};}}`
      :`new Proxy({[Symbol.${key}](){events.push(this===resource?'dispose':'wrong receiver');}},{get(t,k,r){if(k===Symbol.${key}){events.push('get');delete this.get;mark();}return Reflect.get(t,k,r);}})`;
    const source=`const events=[];const stack=new ${async?'AsyncDisposableStack':'DisposableStack'}();const resource=${target};
      events.push(stack.use(resource)===resource);await stack.${async?'disposeAsync':'dispose'}();return events;`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing stack acquisition checkpoint');})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:['get',true,'dispose']});}
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated stack getter');}}}))
      .toMatchObject({ok:true,returnValue:['get',true,'dispose']});
  });

it.each([false,true])('continues successive fallback getters without repeating acquisition (throws=%s)',async throwing=>{
  const source=`const events=[];const stack=new AsyncDisposableStack();try{stack.use({
    get [Symbol.asyncDispose](){events.push('async');mark(1);return null;},
    get [Symbol.dispose](){events.push('sync');mark(2);${throwing?"throw new RangeError('bad');":"return ()=>events.push('dispose');"}}
  });}catch(e){events.push(e.name);}await stack.disposeAsync();return events;`;
  const expected=throwing?['async','sync','RangeError']:['async','sync','dispose'];
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve();},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing fallback checkpoint');})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated fallback getter');}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true])('preserves existing and reentrantly acquired resources on a moved stack (async=%s)',async async=>{
  const dispose=async?'disposeAsync':'dispose';
  const source=`const events=[];const stack=new ${async?'AsyncDisposableStack':'DisposableStack'}();
    stack.adopt('first',x=>events.push(x));let moved;
    stack.use({get [Symbol.dispose](){moved=stack.move();moved.defer(()=>events.push('inner'));mark();return ()=>events.push('outer');}});
    moved.defer(()=>events.push('last'));await moved.${dispose}();return events;`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing moved list checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:['last','outer','inner','first']});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated move');}}}))
    .toMatchObject({ok:true,returnValue:['last','outer','inner','first']});
});

it.each(['phase','resources'])('rejects an inconsistent saved stack acquisition %s',async kind=>{
  const source=`const stack=new AsyncDisposableStack();stack.use({get [Symbol.asyncDispose](){mark();return ()=>{};}});`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing acquisition checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true});}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==='reflection-frame'&&node.operation==='AsyncDisposableStack.use') as any;
  const progress=snapshot.heap[frame.state.id].entries;
  if(kind==='phase')progress.phase='done';
  else progress.resources={kind:'undefined'};
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated acquisition');}}}))
    .rejects.toMatchObject({name:'SnapshotValidationError'});
});

it.each(['sync','async','cleanup'].flatMap(kind=>[false,true].map(mixed=>({kind,mixed}))))(
  'validates legacy inline resource lists ($kind, reference arguments=$mixed)',async({kind,mixed})=>{
  const async=kind!=='sync';
  const source=`const events=[];const stack=new ${async?'AsyncDisposableStack':'DisposableStack'}();stack.defer(()=>events.push('last'));
    ${kind==='cleanup'?'stack.defer(()=>gate());':'await gate();'}await stack.${async?'disposeAsync':'dispose'}();return events;`;
  const gate=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{gate:declareHostOperation(()=>gate.promise,'re-issue')}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(execution));}
  finally{gate.resolve();expect(await execution).toMatchObject({ok:true,returnValue:['last']});}
  for(const node of Object.values(snapshot.heap) as any[]){
    if(['disposable-stack','async-disposable-stack','async-cleanup'].includes(node.kind)){
      node.resources=snapshot.heap[node.resources.id].items.map((ref:any)=>{
        const resource=snapshot.heap[ref.id].entries;
        return {...resource,args:mixed?resource.args:snapshot.heap[resource.args.id].items};
      });
    }
  }
  const resumed=run(source,{snapshot,bindings:{gate:declareHostOperation(async()=>undefined,'re-issue')}});
  if(mixed)await expect(resumed).rejects.toMatchObject({name:'SnapshotValidationError'});
  else expect(await resumed).toMatchObject({ok:true,returnValue:['last']});
});

it.each(['sync','async','fallback'].flatMap(hint=>['move','dispose'].map(action=>({hint,action}))))(
  'retains the original resource list when a $hint getter calls $action',async({hint,action})=>{
    const async=hint!=='sync';
    const dispose=async?'disposeAsync':'dispose';
    const key=hint==='async'?'asyncDispose':'dispose';
    const source=`const events=[];const stack=new ${async?'AsyncDisposableStack':'DisposableStack'}();let moved;
      const resource={get [Symbol.${key}](){events.push('get');${action==='move'?'moved=stack.move();':`stack.${dispose}();`}
        mark();return ()=>events.push('dispose');}};
      events.push(stack.use(resource)===resource);await ${action==='move'?'moved':'stack'}.${dispose}();return events;`;
    // AddDisposableResource appends to the List captured before GetDisposeMethod.
    // move transfers that List; disposal has already finished when the getter returns.
    const expected=['get',true,...(action==='move'?['dispose']:[])];
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing reentrant stack checkpoint');})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated stack getter');}}}))
      .toMatchObject({ok:true,returnValue:expected});
  });
