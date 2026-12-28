import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each([
  ['computed key coercion','class C{[{toString(){mark();return "x"}}](){}}return typeof new C().x;','function'],
  ['heritage prototype getter','class Base{};const Parent=new Proxy(Base,{get(t,k){if(k==="prototype"){mark()}return Reflect.get(t,k)}});class C extends Parent{}return new C() instanceof Base;',true]
])('resumes class evaluation inside %s',async(_name,source,expected)=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source as string,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing class checkpoint')})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution))}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected})}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source as string,{snapshot,bindings:{mark:()=>{throw new Error('Repeated class operation')}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

async function checkpoint(source: string, expected: unknown, point: number, snapshot?: import('./index.js').RunSnapshot) {
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((n: number) => {
    if (n < point) throw new Error(`Repeated class operation ${n}`);
    if (n === point) entered.resolve();
  }, 're-issue')}});
  await Promise.race([entered.promise, execution.then(() => {throw new Error(`Missing class checkpoint ${point}`)})]);
  await execution.pause();
  let saved;
  try {saved = JSON.parse(await dump(execution))} finally {execution.resume()}
  expect(await execution).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot: saved, bindings: {mark: (n: number) => {
    if (n <= point) throw new Error(`Repeated class operation ${n}`);
  }}})).toMatchObject({ok: true, returnValue: expected});
  return saved;
}

it.each(['exotic', 'ordinary'])('retains %s key conversion through successive checkpoints', async kind => {
  const key = kind === 'exotic' ? `get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(hint){mark(2);if(hint!=="string")throw hint;return symbol}}`
    : `get toString(){delete this.toString;mark(1);return function(){mark(2);return {}}},get valueOf(){delete this.valueOf;mark(3);return function(){mark(4);return symbol}}`;
  const source = `const symbol=Symbol('key');const key={${key}};const events=[];
    const C=class Named {[(events.push('key'),key)](){return Named}static x=events.push('static')};
    return [new C()[symbol]()===C,C.name,events]`;
  let saved;
  for (let point=1;point<=(kind==='exotic'?2:4);point++) saved=await checkpoint(source,[true,'Named',['key','static']],point,saved);
});

it('retains heritage trap acquisition and nested target checks', async () => {
  const source=`const events=[];class Base{};const target=new Proxy(Base,{
    getOwnPropertyDescriptor(t,k){mark(3);return Reflect.getOwnPropertyDescriptor(t,k)}
  });const Parent=new Proxy(target,{get get(){delete this.get;mark(1);return function(t,k){mark(2);return Reflect.get(t,k)}}});
  class C extends (events.push('heritage'),Parent){[(events.push('key'),'x')](){return C}}
  return [new C().x()===C,events,Object.getPrototypeOf(C)===Parent]`;
  let saved;
  for (let point=1;point<=3;point++) saved=await checkpoint(source,[true,['heritage','key'],true],point,saved);
});

it.each(['key', 'heritage'])('preserves abrupt completion from %s before later class elements', async kind => {
  const source=`const events=[];try{${kind==='key'
    ? `class C {static [{toString(){mark(1);return 'prototype'}}](){}[(events.push('late'),'x')](){}}`
    : `class C extends new Proxy(class {},{get(){mark(1);return 42}}){[(events.push('late'),'x')](){}}`
  }}catch(e){events.push(e instanceof TypeError)}return events;`;
  await checkpoint(source,[true],1);
});

it('preserves nested class scopes and private names', async () => {
  const source=`const events=[];const Outer=class Outer{#x=3;
    [{toString(){class Inner{#y=4;[{toString(){mark(1);return 'y'}}](){return this.#y}}events.push(new Inner().y());mark(2);return 'x'}}](){return [this.#x,Outer]}};
    return [new Outer().x()[0],new Outer().x()[1]===Outer,events]`;
  let saved;
  for (let point=1;point<=2;point++) saved=await checkpoint(source,[3,true,[4]],point,saved);
});

it('creates distinct class scopes when the same declaration runs again', async () => {
  const source=`const values=[];for(let i=1;i<=2;i++){class C{[{toString(){mark(i);return 'x'}}](){return C}}values.push(C)}return [values[0]!==values[1],new values[0]().x()===values[0],new values[1]().x()===values[1]];`;
  let saved=await checkpoint(source,[true,true,true],1);
  await checkpoint(source,[true,true,true],2,saved);
});

it.each(['async', 'generator', 'async generator'])('resumes class keys inside a %s', async kind => {
  const body=`class C extends null{[{toString(){mark(1);return 'x'}}](){}}return Object.getPrototypeOf(C.prototype)===null`;
  const source=kind==='async'?`return await (async()=>{${body}})()`:
    kind==='generator'?`return (function*(){yield 0;${body}})().next().done===true`:
    `const g=(async function*(){yield 0;${body}})();await g.next();return (await g.next()).value`;
  await checkpoint(kind==='generator'?`const g=(function*(){yield 0;${body}})();g.next();return g.next().value`:source,true,1);
});

it.each(['key phase', 'key conversion', 'heritage phase', 'heritage state'])(
  'rejects inconsistent saved class %s', async kind => {
    const source=kind.startsWith('key')?`class C{[{toString(){mark(1);return 'x'}}](){}}return 1`:
      `class C extends new Proxy(class {},{get(t,k){mark(1);return Reflect.get(t,k)}}){}return 1`;
    const snapshot=await checkpoint(source,1,1);
    const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==='reflection-frame'&&node.operation===(kind.startsWith('key')?'Class.key':'Class.heritage')) as any;
    if(kind.endsWith('phase')){frame.phase='read';frame.key='x'}
    else if(kind==='key conversion')delete frame.conversion;
    else frame.state=frame.property;
    await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated class operation')}}}))
      .rejects.toMatchObject({name:'SnapshotValidationError'});
  });
