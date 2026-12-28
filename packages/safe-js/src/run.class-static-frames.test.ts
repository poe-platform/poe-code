import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each([
  ['static block','class C{static{mark();this.x=1}}return C.x;',1],
  ['static field','class C{static x=(mark(),1)}return C.x;',1],
  ['private static field','class C{static #x=(mark(),1);static get x(){return this.#x}}return C.x;',1],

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

it('preserves completed fields, method mutations, and initializer scopes', async () => {
  const source=`const events=[];const C=class Named{
    static first=(events.push('first'),{value:3});static #private=4;static read(){return this.#private}
    static{var local=5;this.read=()=>local;events.push(Named===this,new.target===undefined);mark(1);this.after=local;}
    static second=(events.push('second'),mark(2),this.first);
    static{events.push(typeof local);mark(3);this.last=this.read()}
  };return [C.name,C.first===C.second,C.after,C.last,events]`;
  const expected=['Named',true,5,5,['first',true,true,'second','undefined']];
  let saved;
  for(let point=1;point<=3;point++)saved=await checkpoint(source,expected,point,saved);
});

it('preserves symbol keys, private methods, superclass access, and inferred names', async () => {
  const source=`const key=Symbol('key');class Base{static get value(){return 6}};
    const C=class extends Base{
      static #method(){return 7}
      static [key]=(mark(1),super.value);
      static arrow=()=>this.#method();
      static {mark(2);this.result=[this[key],this.arrow(),this.arrow.name]}
    };return [C.name,C.result,Object.getPrototypeOf(C)===Base]`;
  let saved;
  for(let point=1;point<=2;point++)saved=await checkpoint(source,['C',[6,7,'arrow'],true],point,saved);
});

it('keeps partial static fields when initialization throws', async () => {
  const source=`const events=[];let escaped;try{class C{
    static x=1;static{escaped=this;mark(1);throw 'stop'}static y=events.push('wrong')
  }}catch(e){events.push(e)}mark(2);return [escaped.x,'y' in escaped,events]`;
  let saved;
  for(let point=1;point<=2;point++)saved=await checkpoint(source,[1,false,['stop']],point,saved);
});

it('restores nested static blocks and pending resource cleanup', async () => {
  const source=`const events=[];class Outer{static{
    using r={[Symbol.dispose](){events.push('dispose');mark(3);events.push('disposed')}};
    class Inner{static{events.push('inner');mark(1);this.value=2}}this.inner=Inner;mark(2);events.push('outer');
  }}return [Outer.inner.value,events]`;
  let saved;
  for(let point=1;point<=3;point++)saved=await checkpoint(source,[2,['inner','outer','dispose','disposed']],point,saved);
});

it('resumes static initialization in repeated declarations', async () => {
  const source=`const classes=[];for(let i=1;i<=2;i++){class C{static x=(mark(i),i)}classes.push(C)}return [classes[0]!==classes[1],classes[0].x,classes[1].x]`;
  let saved=await checkpoint(source,[true,1,2],1);
  await checkpoint(source,[true,1,2],2,saved);
});

it('does not run microtasks between restored static elements', async () => {
  const source=`const events=[];Promise.resolve().then(()=>events.push('tick'));
    class C{static x=(events.push('field'),mark(1),1);static{events.push('block')}static y=events.push('last')}
    events.push('after');await 0;return events`;
  await checkpoint(source,['field','block','last','after','tick'],1);
});

it.each(['async', 'generator', 'async generator'])('preserves static initialization inside a %s',async kind=>{
  const body=`class C{static{mark(1);this.x=2}}return C.x`;
  const source=kind==='async'?`return await (async()=>{${body}})()`:
    kind==='generator'?`const g=(function*(){yield 0;${body}})();g.next();return g.next().value`:
      `const g=(async function*(){yield 0;${body}})();await g.next();return (await g.next()).value`;
  await checkpoint(source,2,1);
});

it.each(['eval', 'Function'])('resumes a static block from %s source',async kind=>{
  const body=`class C{static{mark(1);this.x=7}}`;
  const source=kind==='eval'?`let result;eval(${JSON.stringify(body+'result=C.x;')});return result`:
    `return Function(${JSON.stringify(body+'return C.x;')})()`;
  await checkpoint(source,7,1);
});

it('preserves field inference and lexical this through a restored initializer call',async()=>{
  const source=`class C{static x=(()=>{mark(1);return ()=>[this,new.target]})();static{mark(2)}}return [C.x.name,C.x()[0]===C,C.x()[1]===undefined]`;
  let saved=await checkpoint(source,['',true,true],1);
  await checkpoint(source,['',true,true],2,saved);
});

it.each(['class', 'scope', 'phase', 'binding'])('rejects inconsistent saved static initializer %s',async kind=>{
  const source=`class Other{}class C{static{mark(1);this.x=1}}return C.x`;
  const snapshot=await checkpoint(source,1,1);
  const nodes=Object.values(snapshot.heap) as any[];
  const generator=nodes.find(node=>node.kind==='guest-generator'&&Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='class'&&state.phase==='static'));
  const state=Object.values(generator.expressionStates).find((state:any)=>state.kind==='class') as any;
  if(kind==='class')state.classValue={kind:'ref',id:Number(Object.entries(snapshot.heap).find(([,node]:any)=>node.kind==='guest-class'&&node.name==='Other')![0])};
  else if(kind==='scope')state.initializerScope=state.scope;
  else if(kind==='phase')state.phase='keys';
  else{const scope=snapshot.heap[state.scope.id];scope.cells[scope.bindings[0][1]].value=undefined;}
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated initializer')}}})).rejects.toMatchObject({name:'SnapshotValidationError'});
});

it.each([
  ['heritage',`class Base{}class Outer{static sub=class Inner extends (mark(1),Base){}}return Outer.sub instanceof Function`,true],
  ['conditional heritage',`class Base{}class Outer{static sub=class Inner extends (mark(1)?Base:Base){}}return Outer.sub instanceof Function`,true],
  ['computed key',`class Outer{static sub=class Inner{[(mark(1),'k')](){return 1}}}return new Outer.sub().k()`,1],
  ['dynamic heritage',`return Function("class Base{}class Outer{static sub=class Inner extends (mark(1),Base){}}return Outer.sub instanceof Function")()`,true]
])('resumes a nested class %s within a static field',async(_name,source,expected)=>{
  await checkpoint(source as string,expected,1);
});

it('resumes heritage lookup, key conversion, and static initialization in succession',async()=>{
  const source=`class Base{}const Parent=new Proxy(Base,{get(t,k){if(k==='prototype')mark(1);return Reflect.get(t,k)}});
    class C extends Parent{static [{toString(){mark(2);return 'x'}}]=(mark(3),7)}return [C.x,Object.getPrototypeOf(C)===Parent]`;
  let saved;
  for(let point=1;point<=3;point++)saved=await checkpoint(source,[7,true],point,saved);
});
