import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

const race=`let tick=Promise.resolve();for(let i=0;i<12;i++)tick=tick.then(()=> 'pending');
  try{return await Promise.race([p,tick]);}catch(e){return e.name;}`;

it.each([false,true])('rejects an async function resolving to itself (thenable=%s)',async thenable=>{
  const source=`let p;async function f(){await 0;return ${thenable?'{then(resolve){resolve(p);}}':'p'};}p=f();${race}`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:'TypeError'});
});

it.each([false,true])('retains the async result identity after a checkpoint (thenable=%s)',async thenable=>{
  const source=`let p;async function f(){await 0;mark();return ${thenable?'{then(resolve){resolve(p);}}':'p'};}p=f();${race}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing async return checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:'TypeError'});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated async body');}}}))
    .toMatchObject({ok:true,returnValue:'TypeError'});
});

it.each(['method','nested','custom-promise'])(
  'retains the self-resolution target inside a returned thenable (%s)',async kind=>{
    const body=kind==='nested'?`return {then(resolve){resolve({then(inner){mark();inner(p);}});}};`
      :kind==='custom-promise'?`const q=Promise.resolve(1);q.then=resolve=>{mark();resolve(p);};return q;`
      :`return {then(resolve){mark();resolve(p);}};`;
    const source=`let p;async function f(){${body}}p=f();${race}`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing thenable checkpoint');})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:'TypeError'});}
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated thenable');}}}))
      .toMatchObject({ok:true,returnValue:'TypeError'});
  });

it('preserves independent async adoption while rejecting only direct self-resolution',async()=>{
  expect(await run(`async function f(){return {then(resolve){resolve(Promise.resolve(7));}};}return await f();`))
    .toMatchObject({ok:true,returnValue:7});
});

it.each([false,true])('creates self-resolution errors in the async function realm (thenable=%s)',async thenable=>{
  const owner=await run('return eval');
  const body=`(()=>{let p;async function f(){await 0;return ${thenable?'{then(resolve){resolve(p);}}':'p'};}p=f();return p;})()`;
  const source=`const ForeignTypeError=foreign('TypeError');const p=foreign(${JSON.stringify(body)});
    try{await p;return 'fulfilled';}catch(e){return [e instanceof ForeignTypeError,e instanceof TypeError];}`;
  expect(await run(source,{bindings:{foreign:owner.returnValue}})).toMatchObject({ok:true,returnValue:[true,false]});
});

it('rejects a direct self return before reading its then property',async()=>{
  const source=`let p,finish,reads=0;const result=new Promise(resolve=>finish=resolve);
    async function f(){await 0;return p;}p=f();Promise.prototype.then.call(p,()=>finish('fulfilled'),e=>finish(e.name));
    Object.defineProperty(p,'then',{get(){reads++;return Promise.prototype.then;}});
    return [await result,reads];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:['TypeError',0]});
});

it('leaves mutual adoption pending rather than treating it as direct self-resolution',async()=>{
  const source=`let p,q;async function f(){await 0;return q;}async function g(){await 0;return p;}p=f();q=g();${race}`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:'pending'});
});

it.each([false,true])('restores the realm of a self-resolution rejection (thenable=%s)',async thenable=>{
  const owner=await run('return eval');
  const factory=`mark=>{let p;async function f(){await 0;${thenable?'return {then(resolve){mark();resolve(p);}};':'mark();return p;'}}p=f();return p;}`;
  const source=`const ForeignTypeError=foreign('TypeError');const p=foreign(${JSON.stringify('('+factory+')')})(mark);
    try{await p;return 'fulfilled';}catch(e){return [e instanceof ForeignTypeError,e instanceof TypeError];}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing foreign checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,false]});}
  expect(await run(source,{snapshot,bindings:{foreign:owner.returnValue,mark:()=>{throw new Error('Repeated foreign thenable');}}}))
    .toMatchObject({ok:true,returnValue:[true,false]});
});

it('restores a retained thenable resolver before it resolves to the async result',async()=>{
  const source=`let saved;async function f(){return {then(resolve){saved=resolve;}};}const p=f();
    while(saved===undefined)await 0;await gate();saved(p);${race}`;
  const gate=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{gate:declareHostOperation(()=>gate.promise,'re-issue')}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(execution));}
  finally{gate.resolve();expect(await execution).toMatchObject({ok:true,returnValue:'TypeError'});}
  expect(await run(source,{snapshot,bindings:{gate:declareHostOperation(async()=>undefined,'re-issue')}}))
    .toMatchObject({ok:true,returnValue:'TypeError'});
});

it.each([false,true])('retains the async result through intrinsic Promise adoption (foreign=%s)',async foreign=>{
  const owner=await run('return eval');
  const body=`let p;const x={};const q=Promise.resolve(x);
    async function f(){await 0;return {then(resolve){x.then=r=>r(p);resolve(q);}};}p=f();
    let tick=Promise.resolve();for(let i=0;i<12;i++)tick=tick.then(()=> 'pending');
    try{return await Promise.race([p,tick]);}catch(e){return e instanceof TypeError;}`;
  const source=foreign?`return await foreign(${JSON.stringify('(async()=>{'+body+'})()')});`:body;
  expect(await run(source,{bindings:{foreign:owner.returnValue}})).toMatchObject({ok:true,returnValue:true});
});

it.each([false,true])('restores the target and realm after intrinsic Promise adoption (foreign=%s)',async foreign=>{
  const owner=await run('return eval');
  const body=`let p;const x={};const q=Promise.resolve(x);
    async function f(){await 0;return {then(resolve){x.then=r=>{mark();r(p);};resolve(q);}};}p=f();
    let tick=Promise.resolve();for(let i=0;i<12;i++)tick=tick.then(()=> 'pending');
    try{return await Promise.race([p,tick]);}catch(e){return e instanceof TypeError;}`;
  const source=foreign?`return await foreign(${JSON.stringify('(async mark=>{'+body+'})')})(mark);`:body;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing adoption checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{foreign:owner.returnValue,
    mark:()=>{throw new Error('Repeated adoption');}}})).toMatchObject({ok:true,returnValue:true});
});
