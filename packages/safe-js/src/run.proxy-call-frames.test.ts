import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"bound function primitive return",source:`const F=function(x){mark(1);this.value=x;return 4}.bind(null,3);return new F().value`,expected:3,steps:1},
  {name:"bound class newTarget",source:`class C{constructor(x){mark(1);this.value=x;this.same=new.target===C}}const F=C.bind(null,3);const x=new F();return [x.value,x.same,x instanceof C]`,expected:[3,true,true],steps:1},
  {name:"bound class species",source:`class C{constructor(n){mark(1);this.length=n}}const a=[3];a.constructor={[Symbol.species]:C.bind(null)};const r=a.map(x=>{mark(2);return x*2});return [r.length,r[0],r instanceof C]`,expected:[1,6,true],steps:2},

  {name:"nested Proxy handler",source:`const handler=new Proxy({apply(t,r,args){mark(3);return Reflect.apply(t,r,args)}},{get get(){mark(1);return (t,k,r)=>{mark(2);return Reflect.get(t,k,r)}}});return new Proxy(x=>x*2,handler)(3)`,expected:6,steps:3},
  {name:"construct revocation",source:`const pair=Proxy.revocable(function(){},{get construct(){pair.revoke();mark(1);return ()=>{mark(2);return {value:3}}}});return new pair.proxy().value`,expected:3,steps:2},
  {name:"construct argument identity",source:`let saved;const P=new Proxy(function(){},{construct(t,args){saved=args;args[0]=4;mark(1);return {same:saved===args,value:args[0]}}});return new P(3)`,expected:{same:true,value:4},steps:1},
  {name:"bound constructor",source:`const P=new Proxy(function(x){this.value=x},{get construct(){mark(1);return (t,args)=>{mark(2);return {value:args[0]}}}});return new (P.bind(null,3))().value`,expected:3,steps:2},
  {name:"derived constructor",source:`const P=new Proxy(class {constructor(x){mark(3);this.value=x}},{get construct(){mark(1);return (t,args,n)=>{mark(2);return {value:args[0]}}}});class D extends P {}return new D(3).value`,expected:3,steps:2},
  {name:"async construct trap",source:`const P=new Proxy(function(){},{async construct(){mark(1);await Promise.resolve();return {value:3}}});return (await new P()).value`,expected:3,steps:1},
  {name:"Reflect.apply target",source:`const P=new Proxy(x=>x*2,{get apply(){mark(1);return (t,r,args)=>{mark(2);return Reflect.apply(t,r,args)}}});return Reflect.apply(P,null,[3])`,expected:6,steps:2},

  {name:"missing construct getter",source:`function F(x){mark(2);this.value=x}const P=new Proxy(F,{get construct(){mark(1);return undefined}});return new P(3).value`,expected:3,steps:2},
  {name:"null construct getter",source:`const P=new Proxy(function(x){mark(2);this.value=x},{get construct(){mark(1);return null}});return new P(3).value`,expected:3,steps:2},

  {name:"direct apply getter",source:`const f=new Proxy(x=>x*2,{get apply(){mark(1);return (t,r,args)=>{mark(2);return Reflect.apply(t,r,args)}}});return f(3)`,expected:6,steps:2},
  {name:"array callback apply getter",source:`return [3].map(new Proxy(x=>x*2,{get apply(){mark(1);return (t,r,args)=>{mark(2);return Reflect.apply(t,r,args)}}}))`,expected:[6],steps:2},
  {name:"bound proxy",source:`const f=new Proxy(function(x){return this.value+x},{get apply(){mark(1);return (t,r,args)=>{mark(2);return Reflect.apply(t,r,args)}}});return f.bind({value:3},4)()`,expected:7,steps:2},
  {name:"missing apply",source:`const f=new Proxy(x=>{mark(2);return x*2},{get apply(){mark(1);return undefined}});return f(3)`,expected:6,steps:2},
  {name:"revocation during lookup",source:`const pair=Proxy.revocable(x=>x*2,{get apply(){pair.revoke();mark(1);return (t,r,args)=>{mark(2);return Reflect.apply(t,r,args)}}});return pair.proxy(3)`,expected:6,steps:2},
  {name:"construct getter",source:`const F=new Proxy(function(x){this.value=x},{get construct(){mark(1);return (t,args,n)=>{mark(2);return Reflect.construct(t,args,n)}}});return new F(3).value`,expected:3,steps:2},
  {name:"construct trap",source:`const F=new Proxy(function(){},{construct(t,args){mark(1);return {value:args[0]}}});return new F(3).value`,expected:3,steps:1},
  {name:"species proxy constructor",source:`const a=[3];a.constructor={[Symbol.species]:new Proxy(function(){},{get construct(){mark(1);return ()=>{mark(2);return {}}}})};return a.map(x=>{mark(3);return x*2})[0]`,expected:6,steps:3},
  {name:"throwing apply getter",source:`const f=new Proxy(()=>1,{get apply(){mark(1);throw undefined}});try{f()}catch(e){return e===undefined}`,expected:true,steps:1},
  {name:"primitive construct result",source:`const F=new Proxy(function(){},{construct(){mark(1);return 3}});try{new F()}catch(e){return e instanceof TypeError}`,expected:true,steps:1}
])("retains callable Proxy progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated Proxy call prefix");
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
      if (index <= step) throw new Error("Repeated Proxy call prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("keeps the captured Proxy target charged after revocation during trap lookup", async () => {
  const source=`const pair=Proxy.revocable((function(){const payload='x'.repeat(8000);return ()=>payload.length})(),{get apply(){pair.revoke();mark();return undefined}});return pair.proxy()`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:8000});}
  const bindings={mark:()=>{throw new Error("Repeated Proxy lookup");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:8000});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded",budget:"dataSize"});
});
