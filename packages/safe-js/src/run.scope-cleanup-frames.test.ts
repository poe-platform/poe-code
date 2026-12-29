import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each(['scope'].flatMap(owner=>['sync','async','then'].map(kind=>({owner,kind}))).filter(({owner,kind})=>owner!=='stack'||kind!=='sync'))(
  'resumes $owner cleanup inside its $kind call',async({owner,kind})=>{
    const async=kind!=='sync';
    const method=kind==='then'
      ?`events.push('dispose');return {get then(){events.push('then');mark();return resolve=>{events.push('resolve');resolve();};}};`
      :`events.push('dispose');mark();events.push('finish');`;
    const resource=`{[Symbol.${async?'asyncDispose':'dispose'}](){${method}}}`;
    const source=`const events=[];${owner==='scope'
      ?`{${async?'await using':'using'} r=${resource};events.push('body');}`
      :`const stack=new ${async?'AsyncDisposableStack':'DisposableStack'}();stack.use(${resource});events.push('body');${async?'await ':''}stack.${async?'disposeAsync':'dispose'}();`}
      events.push('after');return events;`;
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

it.each([
  ['top-level', `using r=resource;events.push('body');`],
  ['function', `function f(){using r=resource;events.push('body');return 7}events.push(f());`],
  ['for-of', `for(using r of [resource]){events.push('body');break}`],
  ['for-init', `for(using r=resource;false;){events.push('wrong')}`],
  ['switch case block', `switch(1){case 1:{using r=resource;events.push('body');break}}`],
  ['catch', `try{throw 1}catch{using r=resource;events.push('body')}`],
  ['finally', `try{events.push('body')}finally{using r=resource;}`],
  ['throw', `try{{using r=resource;throw 'body'}}catch(e){events.push(e)}`]
].flatMap(([name,body])=>[false,true].map(async=>({name,async,body:async?body.replaceAll('using ','await using ').replace('function f()', 'async function f()').replace('events.push(f())','events.push(await f())'):body}))))('resumes scope disposal in $name (async=$async)',async({body,async})=>{
  const source=`const events=[];const resource={[Symbol.${async?'asyncDispose':'dispose'}](){events.push('dispose');mark();events.push('done')}};
    ${body}events.push('after');return events;`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing scope checkpoint')})]);
  let snapshot;
  await execution.pause();
  try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
  const fresh=await execution;
  expect(fresh.ok).toBe(true);
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated disposer')}}}))
    .toMatchObject({ok:true,...('returnValue' in fresh?{returnValue:fresh.returnValue}:{})});
});

it('preserves synchronous cleanup job order after a checkpoint',async()=>{
  const source=`const events=[];Promise.resolve().then(()=>events.push('tick'));
    {using r={[Symbol.dispose](){events.push('dispose');mark();events.push('done')}};}events.push('after');await 0;return events;`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing checkpoint')})]);
  await execution.pause();let snapshot;
  try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
  const fresh=await execution;
  expect(fresh).toMatchObject({ok:true,returnValue:['dispose','done','after','tick']});
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated disposer')}}}))
    .toMatchObject({ok:true,returnValue:['dispose','done','after','tick']});
});

it('resumes nested scopes and preserves the pending throw across successive checkpoints',async()=>{
  const source=`const events=[];try{
    using outer={[Symbol.dispose](){events.push('outer');{using inner={[Symbol.dispose](){events.push('inner');mark(1);events.push('inner done')}};}mark(2);throw 'outer'}};
    throw 'body';
  }catch(e){events.push(e instanceof SuppressedError,e.error,e.suppressed)}return events;`;
  const expected=['outer','inner','inner done',true,'outer','body'];
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve()},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing nested checkpoint')})]);
    await execution.pause();
    try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
    expect(await execution).toMatchObject({ok:true,returnValue:expected});
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated disposer')}}})).toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true].flatMap(async=>['case','default','from-default'].map(clause=>({async,clause}))))(
  'resumes block disposal after empty switch $clause fallthrough (async=$async)',async({async,clause})=>{
    const source=`const events=[];{
      ${async?'await using':'using'} r={${async?'async ':''}[Symbol.${async?'asyncDispose':'dispose'}](){events.push('dispose');${async?'await 0;':''}mark();events.push('done')}};
      switch(${clause==='from-default'?3:1}){${clause==='from-default'?'default:':'case 1:'}
      events.push('body');${clause==='default'?'default:':'case 2:'}}}
      events.push('after');return events;`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing switch checkpoint')})]);
    await execution.pause();let snapshot;
    try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
    const expected=['body','dispose','done','after'];
    expect(await execution).toMatchObject({ok:true,returnValue:expected});
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated switch disposer')}}}))
      .toMatchObject({ok:true,returnValue:expected});
  });
