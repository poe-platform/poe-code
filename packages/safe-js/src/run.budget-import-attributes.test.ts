import {expect,it} from "vitest";
import {Budget,dump,run,declareHostOperation,type RunSnapshot} from "./index.js";
it.each([
 ["values", 'try{await import("missing",{with:{extra:"x"}})}catch(e){return e instanceof TypeError}', true],
 ["getters", 'let log="";try{await import({toString(){log+="s";return "missing"}},{get with(){log+="w";return {get extra(){log+="v";return "x"}}}})}catch(e){return [e instanceof TypeError,log]}', [true,"swv"]],
 ["proxy", `let log="";const a=new Proxy({extra:"x"},{ownKeys(){log+="k";return ["extra"]},getOwnPropertyDescriptor(){log+="d";return {enumerable:true,configurable:true}},get(){log+="v";return "x"}});try{await import("missing",{with:a})}catch(e){return [e instanceof TypeError,log]}`, [true,"kdv"]],
 ["multiple entries", `let log="";try{await import("missing",{with:{get first(){log+="a";return "x"},get second(){log+="b";return "y"}}})}catch(e){return [e instanceof TypeError,log]}`, [true,"ab"]],
 ["throwing getter", `let calls=0;const marker={};try{await import("missing",{with:{get extra(){calls++;throw marker}}})}catch(e){return [e===marker,calls]}`, [true,1]],
 ["non-string value", `let calls=0;try{await import("missing",{with:{get type(){calls++;return 1}}})}catch(e){return [e instanceof TypeError,calls]}`, [true,1]],
 ["ignored keys", `let log="";const a={get extra(){log+="v";return "x"},get [Symbol()](){throw Error("symbol getter")}};Object.defineProperty(a,"hidden",{get(){throw Error("hidden getter")}});try{await import("missing",{with:a})}catch(e){return [e instanceof TypeError,log]}`, [true,"v"]],
] as const)("retains import attribute %s across one-step budgets",async(_label,source,expected)=>{
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<200;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
  snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("retains JSON import preparation and namespace identity across one-step budgets", async () => {
  const source = `import data from "dep" with {type:"json"};mark();let calls=0;
    const ns=await import("dep",{with:{get type(){calls++;return "json"}}});
    export const value=[ns.default===data,calls];`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {sourceType:"module",filename:"entry",
    sourceResolver:id=>({id,type:"json",source:'{"value":7}'}),
    bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try { await original.pause(); snapshot=JSON.parse(await dump(original)); }
  finally { original.resume(); expect(await original).toMatchObject({ok:true,returnValue:{value:[true,1]}}); }
  let result;
  for(let slice=0;slice<100;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),
      sourceResolver:()=>{throw Error("Repeated resolver")},bindings:{mark:()=>{throw Error("Repeated prefix")}}});
    try { result=await task;break; } catch(error) {expect(error,String(error)).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.moduleGraph).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:{value:[true,1]}});
});
