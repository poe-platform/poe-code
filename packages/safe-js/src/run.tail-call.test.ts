import {expect,it} from "vitest";
import {Budget,run} from "./index.js";

it.each([
 {name:"direct",source:'function f(n){if(n===0)return 7;return f(n-1)}return f(100)'},
 {name:"mutual",source:'function f(n){if(n===0)return 7;return g(n-1)}function g(n){return f(n)}return f(100)'},
 {name:"conditional",source:'function f(n){return n===0?7:f(n-1)}return f(100)'},
 {name:"logical",source:'function f(n){return n===0&&7||f(n-1)}return f(100)'},
 {name:"sequence",source:'let calls=0;function f(n){if(n===0)return calls;return (calls++,f(n-1))}return f(100)',expected:100},
 {name:"receiver",source:'const obj={value:7,f(n){if(n===0)return this.value;return this.f(n-1)}};return obj.f(100)'},
 {name:"arrow",source:'const f=n=>n===0?7:f(n-1);return f(100)'},
 {name:"escaped scopes",source:'const saved=[];function f(n){if(n===0)return saved[0]()+saved[99]();saved.push(()=>n);return f(n-1)}return f(100)',expected:101},
])("eliminates strict tail frames: $name",async({source,expected=7})=>{
 expect(await run('"use strict";'+source,{budget:new Budget({maxCallDepth:16})})).toMatchObject({ok:true,returnValue:expected});
});

it("retains a frame when work remains after the call",async()=>{
 await expect(run('"use strict";function f(n){if(n===0)return 7;return 1+f(n-1)}return f(100)',{budget:new Budget({maxCallDepth:16})})).rejects.toMatchObject({code:"budgetExceeded",budget:"callDepth"});
});

it.each([
 {name:"optional call",source:'function f(n){return n===0?7:f?.(n-1)}return f(100)'},
 {name:"nullish branch",source:'function f(n){if(n===0)return 7;return undefined??f(n-1)}return f(100)'},
 {name:"tagged call",source:'function f(strings,n){if(n===0)return 7;return f`x${n-1}`}return f`x${100}`'},
 {name:"catch",source:'function f(n){if(n===0)return 7;try{throw n}catch(value){return f(value-1)}}return f(100)'},
 {name:"finally",source:'function f(n){if(n===0)return 7;try{return 1}finally{return f(n-1)}}return f(100)'},
 {name:"loop body",source:'function f(n){if(n===0)return 7;while(true){return f(n-1)}}return f(100)'},
 {name:"switch",source:'function f(n){switch(n){case 0:return 7;default:return f(n-1)}}return f(100)'},
])("recognizes strict tail position in $name",async({source})=>{
 expect(await run('"use strict";'+source,{budget:new Budget({maxCallDepth:16})})).toMatchObject({ok:true,returnValue:7});
});

it.each([
 {name:"finally cleanup",source:'function f(n){if(n===0)return 7;try{return f(n-1)}finally{cleanup++}}let cleanup=0;return f(100)'},
 {name:"for-of cleanup",source:'function f(n){if(n===0)return 7;for(const value of [n])return f(value-1)}return f(100)'},
 {name:"resource disposal",source:'function f(n){if(n===0)return 7;using resource={[Symbol.dispose](){}};return f(n-1)}return f(100)'},
])("retains obligations for $name",async({source})=>{
 await expect(run('"use strict";'+source,{budget:new Budget({maxCallDepth:16})})).rejects.toMatchObject({code:"budgetExceeded",budget:"callDepth"});
});

it("releases discarded activation data before invoking the tail target",async()=>{
 const source='"use strict";function f(n){const transient=String(n)+"x".repeat(8000);if(n===0)return transient.length;return f(n-1)}return f(100)';
 expect(await run(source,{budget:new Budget({dataSize:262144})})).toMatchObject({ok:true,returnValue:8001});
});

it.each([
 {name:"ordinary primitive return",source:'function f(n){if(n===0)return 1;return f(n-1)}function C(){this.value=7;return f(100)}return new C().value'},
 {name:"ordinary object return",source:'function f(n){if(n===0)return {value:7};return f(n-1)}function C(){return f(100)}return new C().value'},
 {name:"class object return",source:'function f(n){if(n===0)return {value:7};return f(n-1)}class C{constructor(){return f(100)}}return new C().value'},
 {name:"derived object return",source:'function f(n){if(n===0)return {value:7};return f(n-1)}class C extends Object{constructor(){return f(100)}}return new C().value'},
])("preserves constructor adaptation around $name tail calls",async({source})=>{
 expect(await run('"use strict";'+source,{budget:new Budget({maxCallDepth:16})})).toMatchObject({ok:true,returnValue:7});
});

it("eliminates frames through low-level guest invocation",async()=>{
 const {invokeBuiltinClosure}=await import('./interp/builtin-call.js');
 const {isSandboxClosure}=await import('./interp/values.js');
 const budget=new Budget({maxCallDepth:16});
 const fresh=await run('"use strict";function f(n){if(n===0)return 7;return f(n-1)}return f',{budget});
 if(!fresh.ok||!isSandboxClosure(fresh.returnValue))throw new Error('Expected guest function');
 expect(await invokeBuiltinClosure(fresh.returnValue,[100],budget,undefined,undefined)).toBe(7);
});

it.each([
 {name:"direct",target:'f'},
 {name:"bound",target:'f.bind(undefined)'},
 {name:"proxy",target:'new Proxy(f,{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}})'},
])("keeps direct and restored closure calls value-only: $name",async({target})=>{
 const {isSandboxClosure}=await import('./interp/values.js');
 const {serialize}=await import('./snapshot/serialize.js');
 const {restore}=await import('./snapshot/restore.js');
 const source='function f(n){if(n===0)return 7;return target(n-1)}const target='+target+';return function(n){return target(n)}';
 const fresh=await run(source,{budget:new Budget({maxCallDepth:16})});
 let fn=fresh.returnValue;
 for(let cycle=0;cycle<3;cycle++){
  if(!isSandboxClosure(fn))throw new Error('Expected guest function');
  expect(await fn.call([100])).toBe(7);
  const snapshot=serialize({source,currentAstNodeId:1,scopeChain:[{id:'external',bindings:{fn}}],callStack:[],pendingPromises:[],moduleBindings:{}});
  const binding=restore(JSON.parse(JSON.stringify(snapshot)),{source,budget:new Budget({maxCallDepth:16})}).currentScope.lookup('fn');
  if(!binding.found)throw new Error('Missing restored function');
  fn=binding.value;
 }
});

it.each([
 'function C(){const value="x".repeat(130000);return f()}',
 'class C{constructor(){const value="x".repeat(130000);return f()}}',
])("releases constructor locals before evaluating its tail target: %s",async(declaration)=>{
 const source='function f(){return {n:"y".repeat(130000).length}}'+declaration+'return new C().n';
 expect(await run(source,{budget:new Budget({dataSize:230000})})).toMatchObject({ok:true,returnValue:130000});
});

it("eliminates frames in a guest callback entered from the host",async()=>{
 expect(await run('"use strict";function f(n){if(n===0)return 7;return f(n-1)}return await call(f)',{
  budget:new Budget({maxCallDepth:16}),bindings:{call:async(cb:(n:number)=>Promise<number>)=>await cb(100)}
 })).toMatchObject({ok:true,returnValue:7});
});

it("keeps direct eval in its lexical caller",async()=>{
 await expect(run('"use strict";function f(n){if(n===0)return 7;return eval("f(n-1)")}return f(100)',{
  budget:new Budget({maxCallDepth:16})
 })).rejects.toMatchObject({code:"budgetExceeded",budget:"callDepth"});
});

it("tail-calls a shadowed eval binding",async()=>{
 const body='function f(n){"use strict";if(n===0)return 7;return eval(n-1)}var eval=f;return f(100)';
 const source=`return Function(${JSON.stringify(body)})();`;
 expect(await run(source,{budget:new Budget({maxCallDepth:16})})).toMatchObject({ok:true,returnValue:7});
});

it("retains cleanup in a switch case block",async()=>{
 const source='const events=[];function f(n){switch(n){case 0:events.push("base");return 7;case 2:{using r={[Symbol.dispose](){events.push("closed")}};return f(n-1)}default:return f(n-1)}}const result=f(3);return [result,events]';
 expect(await run(source)).toMatchObject({ok:true,returnValue:[7,["base","closed"]]});
});

it("checkpoints only the active tail target and resumes without repeated effects",async()=>{
 const {declareHostOperation,dump}=await import('./index.js');
 const source='"use strict";function f(n){if(n===5)mark();if(n===0)return 7;return f(n-1)}return f(100)';
 let reached!:()=>void;
 const ready=new Promise<void>(resolve=>{reached=resolve});
 const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
 await Promise.race([ready,original.then(()=>{throw new Error('Finished before checkpoint')})]);
 let snapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original));}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
 expect(Object.values(snapshot.heap).filter((node:any)=>node.kind==='guest-generator').length).toBeLessThan(6);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,budget:new Budget({maxCallDepth:16}),bindings:{
  mark:declareHostOperation(()=>{throw new Error('Repeated completed tail work')},"re-issue")
 }})).toMatchObject({ok:true,returnValue:7});
});

it.each([
 {name:"call",expression:'f.call(undefined,n-1)'},
 {name:"apply",expression:'f.apply(undefined,[n-1])'},
 {name:"Reflect.apply",expression:'Reflect.apply(f,undefined,[n-1])'},
 {name:"bound",expression:'f.bind(undefined,n-1)()'},
])("eliminates frames forwarded by $name",async({expression})=>{
 expect(await run('"use strict";function f(n){if(n===0)return 7;return '+expression+'}return f(100)',{
  budget:new Budget({maxCallDepth:16})
 })).toMatchObject({ok:true,returnValue:7});
});

it.each([
 {name:"different target and argument count",source:'function start(){return f(40,7)}function f(n,value){if(n===5)mark();if(n===0)return value;return f(n-1,value)}return start()'},
 {name:"tagged call",source:'function tag(){return f(40,7)}function f(n,value){if(n===5)mark();if(n===0)return value;return f(n-1,value)}return tag`unused${9}${8}`'},
 {name:"ordinary primitive constructor",source:'const f=n=>{if(n===5)mark();if(n===0)return 1;return f(n-1)};function C(){this.value=7;return f(40)}return new C().value'},
 {name:"base class primitive constructor",source:'const f=n=>{if(n===5)mark();if(n===0)return 1;return f(n-1)};class C{constructor(){this.value=7;return f(40)}}return new C().value'},
 {name:"derived object constructor",source:'const f=n=>{if(n===5)mark();if(n===0)return {value:7};return f(n-1)};class C extends Object{constructor(){return f(40)}}return new C().value'},
 {name:"super constructor",source:'const f=n=>{if(n===5)mark();if(n===0)return 1;return f(n-1)};class Base{constructor(){this.value=7;return f(40)}}class C extends Base{constructor(){super()}}return new C().value'},
 {name:"spread iterator",source:'function f(n){if(n===5)mark();if(n===0)return {value:7,done:false};return f(n-1)}const it={[Symbol.iterator](){return this},next(){if(this.done)return {done:true};this.done=true;return f(40)}};return [...it][0]'},
 {name:"for-of iterator",source:'function f(n){if(n===5)mark();if(n===0)return {value:7,done:false};return f(n-1)}const it={[Symbol.iterator](){return this},next(){return f(40)}};for(const value of it)return value'},
 {name:"delegating iterator",source:'function f(n){if(n===5)mark();if(n===0)return {value:7,done:false};return f(n-1)}const it={[Symbol.iterator](){return this},next(){return f(40)}};function* g(){yield* it}return g().next().value'},
])("restores a replaced $name activation",async({source})=>{
 const {declareHostOperation,dump}=await import('./index.js');
 let reached!:()=>void;
 const ready=new Promise<void>(resolve=>{reached=resolve});
 source='"use strict";'+source;
 const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
 await Promise.race([ready,original.then(()=>{throw new Error('Finished before checkpoint')})]);
 let snapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original));}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
 expect(Object.values(snapshot.heap).filter((node:any)=>node.kind==='guest-generator').length).toBeLessThan(7);
 expect(await run(source,{snapshot,budget:new Budget({maxCallDepth:16}),bindings:{
  mark:declareHostOperation(()=>{throw new Error('Repeated completed tail work')},"re-issue")
 }})).toMatchObject({ok:true,returnValue:7});
});

it.each([false,true])("eliminates proxy forwarding frames (apply trap: %s)",async(trap)=>{
 const handler=trap?'{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}}':'{}';
 expect(await run('"use strict";const f=new Proxy(function(n){if(n===0)return 7;return f(n-1)},'+handler+');return f(100)',{
  budget:new Budget({maxCallDepth:16})
 })).toMatchObject({ok:true,returnValue:7});
});

it.each([
 {name:"tail argument",source:'function f(n,re){if(n===5)mark();if(n===0)return re.test("a");return f(n-1,/a/)}return f(40,/a/)'},
 {name:"ordinary constructor receiver",source:'function f(n){if(n===5)mark();if(n===0)return 1;return f(n-1)}function C(){this.re=/a/;return f(40)}return new C().re.test("a")'},
 {name:"class constructor receiver",source:'function f(n){if(n===5)mark();if(n===0)return 1;return f(n-1)}class C{constructor(){this.re=/a/;return f(40)}}return new C().re.test("a")'},
])("preserves compiled data in a $name",async({source})=>{
 const {declareHostOperation,dump}=await import('./index.js');
 let entered!:()=>void;
 const ready=new Promise<void>(resolve=>{entered=resolve});
 const original=run('"use strict";'+source,{bindings:{mark:declareHostOperation(()=>entered(),"re-issue")}});
 await Promise.race([ready,original.then(()=>{throw new Error('Finished before checkpoint')})]);
 let snapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original));}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:true});}
 expect(await run('"use strict";'+source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated mark')},"re-issue")}})).toMatchObject({ok:true,returnValue:true});
});

it("preserves the active target across successive tail checkpoints",async()=>{
 const {declareHostOperation,dump}=await import('./index.js');
 const source='"use strict";function f(n){if(n===5||n===3)mark(n);if(n===0)return 7;return f(n-1)}return f(40)';
 let entered!:()=>void;
 let ready=new Promise<void>(resolve=>{entered=resolve});
 const original=run(source,{bindings:{mark:declareHostOperation((n:number)=>{if(n===5)entered()},"re-issue")}});
 await ready;
 let first;
 try{await original.pause();first=JSON.parse(await dump(original));}finally{original.resume()}
 expect(await original).toMatchObject({ok:true,returnValue:7});
 ready=new Promise<void>(resolve=>{entered=resolve});
 const resumed=run(source,{snapshot:first,bindings:{mark:declareHostOperation((n:number)=>{expect(n).toBe(3);entered()},"re-issue")}});
 await ready;
 let second;
 try{await resumed.pause();second=JSON.parse(await dump(resumed));}finally{resumed.resume()}
 expect(await resumed).toMatchObject({ok:true,returnValue:7});
 expect(await run(source,{snapshot:second,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated tail work')},"re-issue")}})).toMatchObject({ok:true,returnValue:7});
});

it("keeps parameter argument identity after a tail replacement",async()=>{
 const {declareHostOperation,dump}=await import('./index.js');
 const source='"use strict";function init(){mark();return 7}function g(a=init()){return a}function f(){return g()}return f()';
 let entered!:()=>void;
 const ready=new Promise<void>(resolve=>{entered=resolve});
 const original=run(source,{bindings:{mark:declareHostOperation(()=>entered(),"re-issue")}});
 await ready;
 let snapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original));}finally{original.resume()}
 expect(await original).toMatchObject({ok:true,returnValue:7});
 expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated parameter work')},"re-issue")}})).toMatchObject({ok:true,returnValue:7});
});

it.each([
 {name:'ordinary new',declaration:'function C(){return iterator.next()}'},
 {name:'class new',declaration:'class C{constructor(){return iterator.next()}}'},
 {name:'super',declaration:'class B{constructor(){return iterator.next()}}class C extends B{constructor(){super()}}'},
].flatMap(entry=>['next','return','throw'].map(method=>({...entry,method}))))("preserves a generator receiver across successive constructor tail checkpoints: $name $method",async({declaration,method})=>{
 const {declareHostOperation,dump}=await import('./index.js');
 const body=method==='next'?'mark(1);mark(2);yield 7':method==='return'?'try{yield 0}finally{mark(1);mark(2)}':'try{yield 0}catch(e){mark(1);mark(2);return e}';
 const source='function* values(){'+body+'}const iterator=values();'+(method==='next'?'':'iterator.next();')+
  declaration.replace('iterator.next()','iterator.'+method+'(7)')+'return new C().value';
 let snapshot:import('./run.js').RunSnapshot|undefined;
 for(const point of [1,2]){
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n<point)throw new Error('Repeated completed generator work');if(n===point)entered()},'re-issue')}});
  await Promise.race([ready,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
 }
 expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated completed generator work')},'re-issue')}}))
  .toMatchObject({ok:true,returnValue:7});
});

it.each(['null','undefined'])("preserves a %s receiver through a super tail call",async(receiver)=>{
 const source='class B{m(){return this}}class C extends B{m(){return super.m()}}return C.prototype.m.call('+receiver+')';
 expect(await run(source)).toMatchObject({ok:true,returnValue:receiver==='null'?null:undefined});
});

it.each([
 {name:'ordinary receiver',declaration:'function C(){this.value=7;mark(1);return f()}',value:'1',expected:7},
 {name:'class receiver',declaration:'class C{constructor(){this.value=7;mark(1);return f()}}',value:'1',expected:7},
 {name:'super receiver',declaration:'class B{constructor(){this.value=7;mark(1);return f()}}class C extends B{constructor(){super()}}',value:'1',expected:7},
 {name:'constructor parameter',declaration:'function C(x=mark(1)){this.value=7;return f()}',value:'1',expected:7},
 {name:'derived receiver',declaration:'class C extends Object{constructor(){super();this.value=7;mark(1);return f()}}',value:'undefined',expected:7},
 {name:'derived primitive check',declaration:'class C extends Object{constructor(){mark(1);return f()}}',value:'1',expected:'TypeError'},
 {name:'derived this check',declaration:'class C extends Object{constructor(){mark(1);return f()}}',value:'undefined',expected:'ReferenceError'},
])("retains constructor completion when restored before the tail handoff: $name",async({declaration,value,expected})=>{
 const {declareHostOperation,dump}=await import('./index.js');
 const source='function f(){mark(2);return '+value+'}'+declaration+'try{return new C().value}catch(e){return e.name}';
 let snapshot:import('./run.js').RunSnapshot|undefined;
 for(const point of [1,2]){
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n<point)throw new Error('Repeated constructor work');if(n===point)entered()},'re-issue')}});
  await Promise.race([ready,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
 }
 expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated constructor work')},'re-issue')}}))
  .toMatchObject({ok:true,returnValue:expected});
});

it.each(['1','undefined'])("preserves derived constructor checks for tail result %s",async(value)=>{
 const source='function f(){return '+value+'}class C extends Object{constructor(){return f()}}try{new C()}catch(e){return e.name}';
 expect(await run(source)).toMatchObject({ok:true,returnValue:value==='1'?'TypeError':'ReferenceError'});
});

it("uses the caller realm for constructor validation after a tail return",async()=>{
 const owner=await run('function value(){return 1}class C extends Object{constructor(){return value()}}C.expected=TypeError.prototype;return C');
 expect(owner.ok).toBe(true);
 expect(await run('try{new foreign()}catch(e){return Object.getPrototypeOf(e)===TypeError.prototype && Object.getPrototypeOf(e)!==foreign.expected}',{bindings:{foreign:owner.returnValue}}))
  .toMatchObject({ok:true,returnValue:true});
});

it("bounds endless tail recursion with the step budget",async()=>{
 await expect(run('function loop(){return loop()}return loop()',{
  budget:new Budget({maxCallDepth:4,maxSteps:100})
 })).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
});

it("omits discarded tail callers from error stacks",async()=>{
 await expect(run('function a(){return b()}function b(){return c()}function c(){return missing}return a()'))
  .rejects.toMatchObject({stack:expect.stringContaining('at c')});
 await expect(run('function a(){return b()}function b(){return c()}function c(){return missing}return a()'))
  .rejects.toMatchObject({stack:expect.not.stringContaining('at b')});
});
