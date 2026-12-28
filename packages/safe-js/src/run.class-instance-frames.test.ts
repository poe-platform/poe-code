import {expect,it} from 'vitest';
import {declareHostOperation,dump,run} from './index.js';

it.each([
  ['implicit base','class C{x=(mark(),1)}return new C().x;',1],
  ['explicit base','class C{x=(mark(),1);constructor(){this.y=2}}return new C().x;',1],
  ['implicit derived','class C extends Object{x=(mark(),1)}return new C().x;',1],
  ['explicit derived','class C extends Object{x=(mark(),1);constructor(){super();this.y=2}}return new C().x;',1],
])('resumes the %s instance field initializer',async(_name,source,expected)=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source as string,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing instance checkpoint')})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution))}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected})}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source as string,{snapshot,bindings:{mark:()=>{throw new Error('Repeated initializer')}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

async function checkpoint(source: string, expected: unknown, point: number, snapshot?: import('./index.js').RunSnapshot) {
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
    if(n<point)throw new Error(`Repeated initializer ${n}`);
    if(n===point)entered.resolve();
  },'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error(`Missing checkpoint ${point}`)})]);
  let saved;
  try{await execution.pause();saved=JSON.parse(await dump(execution))}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected})}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot:saved,bindings:{mark:(n:number)=>{
    if(n<=point)throw new Error(`Repeated initializer ${n}`);
  }}})).toMatchObject({ok:true,returnValue:expected});
  return saved;
}

it.each([false,true])('preserves field order and private method installation, derived=%s',async derived=>{
  const source=`const events=[];class C ${derived?'extends Object':''}{
    #m(){return 3}first=(events.push('first'),{value:this.#m()});
    #p=(mark(${derived?2:1}),this.first);second=(events.push('second'),mark(${derived?3:2}),this.#p);
    constructor(x=(events.push('param'),mark(${derived?1:3}),7)){${derived?'super();':''}events.push('body');this.x=x}
  }const c=new C();return [c.first===c.second,c.second.value,c.x,events]`;
  const expected=[true,3,7,derived?['param','first','second','body']:['first','second','param','body']];
  let saved;
  for(let point=1;point<=3;point++)saved=await checkpoint(source,expected,point,saved);
});

it('resumes an initializer after earlier constructor statements without repeating super',async()=>{
  const source=`const events=[];class Base{constructor(){events.push('base')}}class C extends Base{
    x=(mark(2),7);constructor(){events.push('before');mark(1);if(true){super()}events.push('after')}
  }const c=new C();return [c.x,events]`;
  let saved=await checkpoint(source,[7,['before','base','after']],1);
  await checkpoint(source,[7,['before','base','after']],2,saved);
});

it('preserves an escaped receiver when a later field throws',async()=>{
  const source=`let escaped;const events=[];class C{first=(escaped=this,1);second=(mark(1),(()=>{throw 'stop'})());last=events.push('wrong')}
    try{new C()}catch(e){events.push(e)}mark(2);return [escaped.first,'second' in escaped,'last' in escaped,events]`;
  let saved=await checkpoint(source,[1,false,false,['stop']],1);
  await checkpoint(source,[1,false,false,['stop']],2,saved);
});

it('retains superclass access, new.target, and anonymous field names',async()=>{
  const source=`class Base{get answer(){mark(1);return 42}}class C extends Base{
    x=super.answer;f=function(){};arrow=()=>this;klass=class{};target=new.target;
    constructor(){super();mark(2)}
  }const c=new C();return [c.x,c.f.name,c.arrow.name,c.klass.name,c.arrow()===c,c.target===undefined]`;
  let saved=await checkpoint(source,[42,'f','arrow','klass',true,true],1);
  await checkpoint(source,[42,'f','arrow','klass',true,true],2,saved);
});

it('restores an instance field of a class created by direct eval',async()=>{
  const source=`const C=eval('(class C{x=(mark(1),5)})');return new C().x`;
  await checkpoint(source,5,1);
});

it('resumes fields initialized by a lexical super call',async()=>{
  const source=`const events=[];class C extends Object{x=(mark(1),7);constructor(){const init=()=>super();init();events.push('after')}}
    return [new C().x,events]`;
  await checkpoint(source,[7,['after']],1);
});

it('resumes a Proxy defineProperty trap without reevaluating the field value',async()=>{
  const source=`const events=[];class Base{constructor(){return new Proxy({}, {defineProperty(o,k,d){events.push(k);mark(1);return Reflect.defineProperty(o,k,d)}})}}
    class C extends Base{x=(events.push('value'),5)}return [new C().x,events]`;
  await checkpoint(source,[5,['value','x']],1);
});

it('resumes defining a field without an initializer on a returned Proxy',async()=>{
  const source=`class Base{constructor(){return new Proxy({}, {defineProperty(o,k,d){mark(1);return Reflect.defineProperty(o,k,d)}})}}
    class C extends Base{x}const c=new C();return [Object.hasOwn(c,'x'),c.x===undefined]`;
  await checkpoint(source,[true,true],1);
});

it('resumes typed array field conversion without repeating the value expression',async()=>{
  const source=`const events=[];class C extends Uint8Array{0=(events.push('value'),{valueOf(){mark(1);return 7}})}
    return [new C(1)[0],events]`;
  await checkpoint(source,[7,['value']],1);
});

it('retains independent nested instance initializers and constructors',async()=>{
  const source=`const events=[];class Inner{x=(mark(2),2)}class Outer{
    first=(events.push('first'),mark(1),1);inner=new Inner();last=(mark(3),3)
  }const o=new Outer();return [o.first,o.inner.x,o.last,events]`;
  let saved;
  for(let point=1;point<=3;point++)saved=await checkpoint(source,[1,2,3,['first']],point,saved);
});

it('keeps field initialization after abrupt super return and repeated super calls',async()=>{
  const source=`const events=[];class C extends Object{
    first=(events.push('first'),mark(1),1);second=(()=>{throw 'field'})();
    constructor(){try{super()}catch(e){events.push(e)}try{super()}catch(e){events.push(e.name)}return this}
  }const c=new C();return [c.first,'second' in c,events]`;
  await checkpoint(source,[1,false,['first','field','ReferenceError']],1);
});

it.each(['heritage','key','static'])('restores a nested class %s during instance initialization',async kind=>{
  const nested=kind==='heritage'?`class extends (mark(1),Object){static x=2}`:
    kind==='key'?`class{static [(mark(1),'x')]=2}`:`class{static{mark(1);this.x=2}}`;
  const source=`class Outer{#x=1;inner=${nested};read(){return this.#x+this.inner.x}}return new Outer().read()`;
  await checkpoint(source,3,1);
});

it('predeclares constructor parameters after resuming base field initialization',async()=>{
  const source=`let y=99;class C{field=(mark(1),1);constructor(x=y,y=2){this.x=x}}
    try{return new C().x}catch(e){return e.name}`;
  await checkpoint(source,'ReferenceError',1);
});

it.each(['constructor scope','this value','missing this'])('rejects an inconsistent instance initializer %s',async kind=>{
  const source=`let a='outer';class C extends Object{x=(mark(1),a);constructor(a){super();this.a=a}}return new C('parameter').x`;
  const snapshot=await checkpoint(source,'outer',1);
  const construction=(Object.values(snapshot.heap) as any[]).find(node=>node.kind==='construction-environment'&&node.fields!==undefined);
  expect(construction).toBeDefined();
  if(kind==='constructor scope')construction.fields.scope=construction.thisScope;
  else{
    const scope=(snapshot.heap as any)[construction.fields.scope.id];
    const binding=scope.bindings.find(([name]:[string,number])=>name==='this');
    if(kind==='this value')scope.cells[binding[1]].value=construction.constructor;
    else scope.bindings=[];
  }
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated initializer')}}}))
    .rejects.toMatchObject({name:'SnapshotValidationError'});
});
