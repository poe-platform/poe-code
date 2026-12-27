import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"mutating arguments",source:`function f(a,b){mark(3);return a+b}const args={length:2,get 0(){Object.defineProperty(this,0,{value:9});mark(1);return 3},get 1(){mark(2);return 4}};return f.apply(null,args)`,expected:7,steps:3},
  {name:"captured bind prototype",source:`function f(){}const first={tag:1};Object.setPrototypeOf(f,first);Object.defineProperty(f,'length',{get(){Object.setPrototypeOf(f,{tag:2});mark(1);return 0}});const b=Function.prototype.bind.call(f,null);return Object.getPrototypeOf(b)===first`,expected:true,steps:1},
  {name:"bind ignores nonnumeric length",source:`function f(){}Object.defineProperty(f,'length',{value:{valueOf(){throw 'coerced'}}});Object.defineProperty(f,'name',{get(){mark(1);return Symbol()}});const b=f.bind(null);return [b.length,b.name]`,expected:[0,'bound '],steps:1},
  {name:"bind revoked during name read",source:`function f(){}const pair=Proxy.revocable(f,{get(t,k,r){if(k==='name'){pair.revoke();mark(1);return 'f'}return Reflect.get(t,k,r)}});const b=Function.prototype.bind.call(pair.proxy,null);mark(2);return [b.name,b.length]`,expected:['bound f',0],steps:2},
  {name:"bind without own length",source:`const p=new Proxy(function f(){},{getOwnPropertyDescriptor(t,k){if(k==='length'){mark(1);return undefined}return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k,r){if(k==='length')throw 'length';if(k==='name'){mark(2);return 'f'}return Reflect.get(t,k,r)}});const b=Function.prototype.bind.call(p,null);return [b.name,b.length]`,expected:['bound f',0],steps:2},
  {name:"Reflect.construct proxy",source:`const p=new Proxy(function(){},{get construct(){mark(1);return (t,args)=>{mark(2);return {value:args[0]}}}});return Reflect.construct(p,[3]).value`,expected:3,steps:2},
  {name:"async apply target",source:`async function f(){mark(1);await Promise.resolve();return 3}return await f.apply(null,[])`,expected:3,steps:1},
  {name:"nested binding",source:`function f(){}function g(){}Object.defineProperty(g,'name',{get(){mark(1);return 'g'}});Object.defineProperty(f,'length',{get(){g.bind(null);mark(2);return 1}});Object.defineProperty(f,'name',{get(){mark(3);return 'f'}});const b=f.bind(null);return [b.name,b.length]`,expected:['bound f',1],steps:3},

  {name:"Reflect.construct target",source:`function F(x){mark(1);this.value=x;return 4}return Reflect.construct(F,[3]).value`,expected:3,steps:1},
  {name:"Reflect.construct arguments",source:`function F(x){mark(4);this.value=x}const args={get length(){mark(1);return {valueOf(){mark(2);return 1}}},get 0(){mark(3);return 3}};return Reflect.construct(F,args).value`,expected:3,steps:4},
  {name:"Reflect.construct newTarget",source:`function N(){}function F(){mark(1);this.same=new.target===N}const r=Reflect.construct(F,[],N);return [r.same,Object.getPrototypeOf(r)===N.prototype]`,expected:[true,true],steps:1},
  {name:"Reflect.construct class",source:`class F{constructor(x){mark(1);this.value=x}}return Reflect.construct(F,[3]).value`,expected:3,steps:1},
  {name:"Function.apply arguments",source:`function f(x){mark(4);return x*2}return f.apply(null,{get length(){mark(1);return {valueOf(){mark(2);return 1}}},get 0(){mark(3);return 3}})`,expected:6,steps:4},
  {name:"Reflect.apply arguments",source:`function f(x){mark(2);return x*2}return Reflect.apply(f,null,{get length(){mark(1);return 1},0:3})`,expected:6,steps:2},
  {name:"Function.bind metadata",source:`function f(x,y){mark(3);return x+y}Object.defineProperty(f,'length',{get(){mark(1);return 2}});Object.defineProperty(f,'name',{get(){mark(2);return 'f'}});const b=f.bind(null,4);return [b.length,b.name,b(3)]`,expected:[1,'bound f',7],steps:3},
  {name:"Function.bind proxy metadata",source:`function f(x){mark(5);return x*2}const p=new Proxy(f,{getPrototypeOf(t){mark(1);return Reflect.getPrototypeOf(t)},getOwnPropertyDescriptor(t,k){if(k==='length')mark(2);return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k,r){if(k==='length')mark(3);if(k==='name')mark(4);return Reflect.get(t,k,r)}});const b=Function.prototype.bind.call(p,null,3);return [b.length,b.name,b()]`,expected:[0,'bound f',6],steps:5},
  {name:"bound apply",source:`function f(x){mark(2);return x*2}const apply=Function.prototype.apply.bind(f);return apply(null,{get length(){mark(1);return 1},0:3})`,expected:6,steps:2},
  {name:"throwing apply element",source:`try{(()=>0).apply(null,{length:1,get 0(){mark(1);throw undefined}})}catch(e){return e===undefined}`,expected:true,steps:1},
  {name:"throwing bind name",source:`function f(){}Object.defineProperty(f,'name',{get(){mark(1);throw new TypeError('stop')}});try{f.bind(null)}catch(e){return [e instanceof TypeError,e.message]}`,expected:[true,'stop'],steps:1}
])("retains function method progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated function method prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution).catch(error => {
        throw new Error(`Cannot checkpoint ${name} at step ${step}`, {cause: error});
      }));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated function method prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains collected arguments after their source removes them", async () => {
  const source=`const args={length:2,0:{payload:'x'.repeat(8000)},get 1(){delete this[0];mark();return 4}};return function(a,b){return [a.payload.length,b]}.apply(null,args)`;
  const entered=Promise.withResolvers<void>();const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[8000,4]});}
  const bindings={mark:()=>{throw new Error("Repeated argument read");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:[8000,4]});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded",budget:"dataSize"});
});
