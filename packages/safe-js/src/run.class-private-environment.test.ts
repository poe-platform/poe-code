import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each(['direct','IIFE','arrow'])('keeps the enclosing private environment in %s heritage',async kind=>{
  const base=`class Base{read(o){return o.#p}has(o){return #p in o}}`;
  const heritage=kind==='direct'?`(${base})`:kind==='IIFE'?`(function(){return ${base}})()`:`(()=>${base})()`;
  const source=`class Outer{#p='outer';make(){class Inner extends ${heritage}{#p='inner';own(){return this.#p}}
    const inner=new Inner();return [inner.read(this),inner.own(),inner.has(this),inner.has(inner)]}}return new Outer().make()`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:['outer','inner',true,false]});
});

it('retains the class name binding shared with heritage closures',async()=>{
  const source=`class Outer{#p=1;make(){let captured;class Inner extends (captured=()=>Inner,class Base{read(o){return o.#p}}){#p=2;own(){return this.#p}}
    const inner=new Inner();return [captured()===Inner,inner.read(this),inner.own()]}}return new Outer().make()`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,1,2]});
});

it('retains separate heritage and body private names across successive checkpoints',async()=>{
  const source=`class Outer{#p='outer';make(){class Inner extends (function(){mark(1);return class Base{read(o){return o.#p}}})(){#p='inner';
    [{toString(){mark(2);return 'own'}}](){return this.#p}}
    mark(3);const inner=new Inner();return [inner.read(this),inner.own()]}}return new Outer().make()`;
  let snapshot;
  for(let step=1;step<=3;step++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<step)throw new Error('Repeated private-environment work');if(n===step)entered.resolve();
    },'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing private-environment checkpoint')})]);
    await execution.pause();
    try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
    expect(await execution).toMatchObject({ok:true,returnValue:['outer','inner']});
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated class work')}}})).toMatchObject({ok:true,returnValue:['outer','inner']});
});

it.each(['field','method','accessor'])('keeps distinct private %s identities in heritage and computed keys',async kind=>{
  const outer=kind==='field'?`#p='outer'`:kind==='method'?`#p(){return 'outer'}`:`get #p(){return 'outer'}`;
  const inner=kind==='field'?`#p='inner'`:kind==='method'?`#p(){return 'inner'}`:`get #p(){return 'inner'}`;
  const read=kind==='method'?'o.#p()':'o.#p';
  const source=`class Outer{${outer};make(){let bodyRead;class Inner extends (class {read(o){return ${read}}}){
    ${inner};[(bodyRead=o=>${read},'key')](){}}
    return [new Inner().read(this),bodyRead(new Inner())]}}return new Outer().make()`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:['outer','inner']});
});

it('keeps a heritage getter closure bound to the outer static private name',async()=>{
  const source=`class Outer{static #p='outer';static make(){class Inner extends (class {static read(o){return o.#p}}){static #p='inner';static own(){return this.#p}}
    return [Inner.read(this),Inner.own()]}}return Outer.make()`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:['outer','inner']});
});

it('retains the inherited private environment in direct eval heritage',async()=>{
  const source=`class Outer{#p='outer';make(){class Inner extends eval('(class Base{read(o){return o.#p}})'){#p='inner';own(){return this.#p}}
    return [new Inner().read(this),new Inner().own()]}}return new Outer().make()`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:['outer','inner']});
});

it('keeps private identities in an async closure created during heritage',async()=>{
  const source=`class Outer{#p='outer';async make(){let read;class Inner extends (read=async o=>{await 0;return o.#p},Object){#p='inner'}return await read(this)}}return await new Outer().make()`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:'outer'});
});

it('restores static initialization with distinct heritage and body private environments',async()=>{
  const source=`class Outer{static #p='outer';static make(){class Inner extends (class {static read(o){return o.#p}}){
    static #p='inner';static{mark();this.result=[this.read(Outer),this.#p]}}
    return Inner.result}}return Outer.make()`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing static private checkpoint')})]);
  await execution.pause();let snapshot;
  try{snapshot=JSON.parse(await dump(execution))}finally{execution.resume()}
  expect(await execution).toMatchObject({ok:true,returnValue:['outer','inner']});
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated static initializer')}}}))
    .toMatchObject({ok:true,returnValue:['outer','inner']});
});
