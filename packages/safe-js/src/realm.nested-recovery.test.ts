import {expect,it} from "vitest";
import {Budget,createRealm,dump,run,declareHostOperation,defineExtension} from "./index.js";

it("resumes nested extension evaluation without repeating effects",async ()=>{
  const effects:number[]=[];
  const extension=defineExtension({manifest:{version:1,name:"nested-recovery",capabilities:["source:nested"],globals:["nested"]},setup(context){
    const operation=context.nestedOperation(()=>context.evaluateNested("globalThis.total=0;for(let i=0;i<10;i++){effect(i);total+=i;}"));
    return {globals:{nested:declareHostOperation(operation,"re-issue")}};
  }});
  const bindings={effect:(i:number)=>effects.push(i)};
  const realm=createRealm({extensions:[extension],grants:["source:nested"],bindings,budget:new Budget({maxSteps:80})});
  let snapshot;
  try{
    await expect(realm.evaluate("await nested();globalThis.after=true;")).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  expect(effects.length).toBeGreaterThan(0);
  expect(effects.length).toBeLessThan(10);
  const restored=createRealm({snapshot,extensions:[extension],grants:["source:nested"],bindings});
  try{expect(await restored.evaluate("return [total,after];")).toMatchObject({ok:true,returnValue:[45,true]});}
  finally{await restored.close();}
  expect(effects).toEqual([0,1,2,3,4,5,6,7,8,9]);
});

it.each([false,true])("resumes sequential nested calls and the host tail (repeated=%s)",async repeated=>{
  const effects:number[]=[],tails:number[]=[];
  const extension=defineExtension({manifest:{version:1,name:"sequential-nested",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested("effect(-1);globalThis.total=0;");
      await context.evaluateNested("for(let i=0;i<20;i++){effect(i);total+=i;}");
      tails.push(1);
      return 7;
    }),"re-issue")}};
  }});
  const bindings={effect:(i:number)=>effects.push(i)};
  let snapshot,result;
  for(let slice=0;slice<20;slice++){
    const realm=createRealm({snapshot,extensions:[extension],grants:["source:nested"],bindings,
      budget:new Budget(slice===0||repeated?{maxSteps:80}:{})});
    try{
      result=await realm.evaluate(slice===0?"globalThis.answer=await nested();":"return [total,answer];");
      break;
    }catch(error){
      expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});
      snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
    }finally{await realm.close();}
  }
  expect(result).toMatchObject({ok:true,returnValue:[190,7]});
  expect(effects).toEqual([-1,...Array.from({length:20},(_,i)=>i)]);
  expect(tails).toEqual([1]);
});

it("recovers nested host operations at two guest depths",async()=>{
  const effects:number[]=[],tails:string[]=[];
  const extension=defineExtension({manifest:{version:1,name:"recursive-nested",capabilities:["source:nested"],globals:["outer","inner"]},setup(context){
    return {globals:{
      outer:declareHostOperation(context.nestedOperation(async()=>{
        await context.evaluateNested("effect(-1);await inner();effect(10);");
        tails.push("outer");
      }),"re-issue"),
      inner:declareHostOperation(context.nestedOperation(async()=>{
        await context.evaluateNested("globalThis.total=0;for(let i=0;i<10;i++){effect(i);total+=i;}");
        tails.push("inner");
      }),"re-issue")
    }};
  }});
  const bindings={effect:(i:number)=>effects.push(i)};
  const realm=createRealm({extensions:[extension],grants:["source:nested"],bindings,budget:new Budget({maxSteps:80})});
  let snapshot;
  try{
    await expect(realm.evaluate("await outer();globalThis.after=true;")).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  const restored=createRealm({snapshot,extensions:[extension],grants:["source:nested"],bindings});
  try{expect(await restored.evaluate("return [total,after];")).toMatchObject({ok:true,returnValue:[45,true]});}
  finally{await restored.close();}
  expect(effects).toEqual([-1,...Array.from({length:11},(_,i)=>i)]);
  expect(tails).toEqual(["inner","outer"]);
});

it("preserves pending nested execution and host result through a normal checkpoint",async()=>{
  const classicScripts=false;
  const effects:string[]=[],tails:string[]=[];
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const extension=defineExtension({manifest:{version:1,name:"nested-wait",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested('effect("first");globalThis.first=1;');
      await context.evaluateNested('effect("before");try{await wait();}finally{effect("cleanup");}');
      tails.push("host-tail");return 9;
    }),"re-issue")}};
  }});
  const bindings={effect:(value:string)=>effects.push(value),wait:declareHostOperation(()=>{entered();return new Promise<void>(()=>{});},"re-issue")};
  const realm=createRealm({classicScripts,extensions:[extension],grants:["source:nested"],bindings});
  const task=realm.evaluate("globalThis.answer=await nested();").catch(error=>error);
  let snapshot;
  try{
    await ready;await realm.pause();snapshot=JSON.parse(await dump(realm));
  }finally{await realm.close();await task;}
  effects.length=0;
  const restored=createRealm({snapshot,classicScripts,extensions:[extension],grants:["source:nested"],bindings:{...bindings,
    wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}});
  try{expect(await restored.evaluate(classicScripts?"[first,answer];":"return [first,answer];")).toMatchObject({ok:true,returnValue:[1,9]});}
  finally{await restored.close();}
  expect(effects).toEqual(["cleanup"]);
  expect(tails).toEqual(["host-tail"]);
});

it.each([false,true])("keeps declared nested calls joined to their caller (classic=%s)",async classicScripts=>{
  const extension=defineExtension({manifest:{version:1,name:"joined-nested",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested("globalThis.value=7;");return 9;
    }),"re-issue")}};
  }});
  const realm=createRealm({classicScripts,extensions:[extension],grants:["source:nested"]});
  try{expect(await realm.evaluate("globalThis.value=0;const answer=nested();"+(classicScripts?"[value,answer];":"return [value,answer];")))
    .toMatchObject({ok:true,returnValue:[7,9]});}finally{await realm.close();}
});

it.each([
  ["function", "function f(){return nested();}globalThis.answer=f();"],
  ["async prefix", "async function f(){return nested();}globalThis.answer=await f();"],
  ["constructor", "class C{constructor(){this.value=nested();}}globalThis.answer=new C().value;"],
  ["getter", "globalThis.answer=({get value(){return nested();}}).value;"],
  ["generator", "function* f(){return nested();}globalThis.answer=f().next().value;"],
  ["async generator", "async function* f(){return nested();}globalThis.answer=(await f().next()).value;"],
  ["array callback", "globalThis.answer=[1].map(()=>nested())[0];"],
  ["promise callback", "globalThis.answer=await Promise.resolve().then(()=>nested());"]
])("resumes a joined nested call through a %s",async(_name,source)=>{
  const effects:number[]=[];
  const extension=defineExtension({manifest:{version:1,name:"nested-caller",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested("for(let i=0;i<10;i++)effect(i);");return 9;
    }),"re-issue")}};
  }});
  const bindings={effect:(i:number)=>effects.push(i)};
  let snapshot;
  const realm=createRealm({extensions:[extension],grants:["source:nested"],bindings,budget:new Budget({maxSteps:80})});
  try{
    await expect(realm.evaluate(source)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  const restored=createRealm({snapshot,extensions:[extension],grants:["source:nested"],bindings});
  try{expect(await restored.evaluate("return answer;")).toMatchObject({ok:true,returnValue:9});}
  finally{await restored.close();}
  expect(effects).toEqual(Array.from({length:10},(_,i)=>i));
});

it("recovers a joined nested call through run()",async()=>{
  const effects:number[]=[];
  const extension=defineExtension({manifest:{version:1,name:"nested-run",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested("for(let i=0;i<10;i++)effect(i);");return 9;
    }),"re-issue")}};
  }});
  const source="return nested();",options={extensions:[extension],grants:["source:nested"],bindings:{effect:(i:number)=>effects.push(i)}};
  const task=run(source,{...options,budget:new Budget({maxSteps:60})});
  await expect(task).rejects.toMatchObject({budget:"steps"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(await run(source,{...options,snapshot})).toMatchObject({ok:true,returnValue:9});
  expect(effects).toEqual(Array.from({length:10},(_,i)=>i));
});

it("preserves a nested guest exception after recovery",async()=>{
  const effects:number[]=[];
  const extension=defineExtension({manifest:{version:1,name:"nested-throw",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested('for(let i=0;i<10;i++)effect(i);throw new TypeError("bad");');
    }),"re-issue")}};
  }});
  const bindings={effect:(i:number)=>effects.push(i)};
  const realm=createRealm({extensions:[extension],grants:["source:nested"],bindings,budget:new Budget({maxSteps:60})});
  let snapshot;
  try{
    await expect(realm.evaluate("globalThis.answer=nested();")).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  const restored=createRealm({snapshot,extensions:[extension],grants:["source:nested"],bindings});
  try{await expect(restored.evaluate("return answer;")).rejects.toThrow("bad");}
  finally{await restored.close();}
  expect(effects).toEqual(Array.from({length:10},(_,i)=>i));
});

it("recovers cancellation during nested execution and finishes both finally blocks",async()=>{
  const effects:number[]=[],cleanup:string[]=[];
  const controller=new AbortController();
  const extension=defineExtension({manifest:{version:1,name:"nested-cancel",capabilities:["source:nested"],globals:["nested"]},setup(context){
    return {globals:{nested:declareHostOperation(context.nestedOperation(async()=>{
      await context.evaluateNested('try{for(let i=0;i<10;i++)effect(i);}finally{clean("inner");}');
    }),"re-issue")}};
  }});
  const options={extensions:[extension],grants:["source:nested"]};
  const realm=createRealm({...options,signal:controller.signal,bindings:{
    effect:(i:number)=>{effects.push(i);if(i===3)controller.abort(new Error("stop"));},clean:(value:string)=>cleanup.push(value)}});
  let snapshot;
  try{
    await expect(realm.evaluate('try{nested();globalThis.after=true;}finally{clean("outer");}')).rejects.toThrow("stop");
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  cleanup.length=0;
  const restored=createRealm({...options,snapshot,bindings:{effect:(i:number)=>effects.push(i),clean:(value:string)=>cleanup.push(value)}});
  try{expect(await restored.evaluate("return after;")).toMatchObject({ok:true,returnValue:true});}
  finally{await restored.close();}
  expect(effects).toEqual(Array.from({length:10},(_,i)=>i));
  expect(cleanup).toEqual(["inner","outer"]);
});

it.each(["guest wait", "host prefix", "host tail", "host catch"])("recovers nested cancellation at a %s", async boundary => {
  const controller = new AbortController(), effects: number[] = [];
  let restoring = false, entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const hold = () => {entered(); return restoring ? Promise.resolve() : new Promise<void>(() => {});};
  const extension = defineExtension({
    manifest: {version: 1, name: "nested-boundary", capabilities: ["source:nested"], globals: ["nested"]},
    setup(context) {return {globals: {nested: declareHostOperation(context.nestedOperation(async () => {
      if (boundary === "host prefix") await hold();
      try {
        await context.evaluateNested(boundary === "guest wait"
          ? "effect(0);await wait();for(let i=1;i<5;i++)effect(i);"
          : "for(let i=0;i<5;i++)effect(i);");
      } catch (error) {
        if (boundary !== "host catch") throw error;
        await hold();
      }
      if (boundary === "host tail") await hold();
      return 7;
    }), "re-issue")}};}
  });
  const options = {extensions: [extension], grants: ["source:nested"]};
  const realm = createRealm({...options, signal: controller.signal, bindings: {
    effect: (i: number) => {effects.push(i); if (boundary === "host catch" && i === 2) controller.abort(new Error("stop"));},
    wait: declareHostOperation(hold, "re-issue")
  }});
  const task = realm.evaluate("globalThis.answer=nested();");
  void task.catch(() => {});
  let snapshot;
  try {
    if (boundary !== "host catch") {await ready; controller.abort(new Error("stop"));}
    await expect(task).rejects.toThrow("stop");
    snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
  } finally {await realm.close();}
  restoring = true;
  const restored = createRealm({...options, snapshot, bindings: {
    effect: (i: number) => effects.push(i), wait: declareHostOperation(hold, "re-issue")
  }});
  try {expect(await restored.evaluate("return answer;")).toMatchObject({ok: true, returnValue: 7});}
  finally {await restored.close();}
  expect(effects).toEqual([0, 1, 2, 3, 4]);
});

it.each(["settle", "close", "checkpoint"].flatMap(action => ["source", "callback"].map(kind => ({action, kind}))))("keeps a single nested host wait schedulable through $action ($kind)", async ({action, kind}) => {
  let entered!: () => void, finish!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const effects: string[] = [];
  const extension = defineExtension({manifest: {version: 1, name: "single-nested-wait", capabilities: ["source:nested"], globals: ["nested"]},
    setup(context) {return {globals: {nested: declareHostOperation(context.nestedOperation(async (callback?: () => Promise<unknown>) => {
      if (kind === "callback") await callback!();
      else await context.evaluateNested('effect("before");await wait();effect("after");');
      return 9;
    }), "re-issue")}};}
  });
  const options = {extensions: [extension], grants: ["source:nested"]};
  const realm = createRealm({...options, bindings: {effect: (value: string) => effects.push(value),
    wait: declareHostOperation(() => {entered(); return new Promise<void>(resolve => {finish = resolve;});}, "re-issue")}});
  const task = realm.evaluate(kind === "callback"
    ? 'globalThis.answer=nested(async()=>{effect("before");await wait();effect("after");});return answer;'
    : "globalThis.answer=nested();return answer;");
  void task.catch(() => {});
  let snapshot;
  try {
    await ready;
    if (action === "settle") {
      finish(); expect(await task).toMatchObject({ok: true, returnValue: 9});
      expect(effects).toEqual(["before", "after"]);
    } else {
      if (action === "checkpoint") {await realm.pause(); snapshot = JSON.parse(await dump(realm));}
      await realm.close(); await expect(task).rejects.toThrow();
    }
  } finally {await realm.close();}
  if (snapshot !== undefined) {
    const restored = createRealm({...options, snapshot, bindings: {effect: (value: string) => effects.push(value),
      wait: declareHostOperation(() => Promise.resolve(), "re-issue")}});
    try {expect(await restored.evaluate("return answer;")).toMatchObject({ok: true, returnValue: 9});}
    finally {await restored.close();}
    expect(effects).toEqual(["before", "after"]);
  }
});

it.each(["const =;", 123])("preserves a caught nested source failure while resuming later guest work (%s)", async source => {
  const effects: number[] = [], failures: Error[] = [];
  const extension = defineExtension({manifest: {version: 1, name: "nested-syntax", capabilities: ["source:nested"], globals: ["nested"]},
    setup(context) {return {globals: {nested: declareHostOperation(context.nestedOperation(async () => {
      try {await context.evaluateNested(source as string);} catch (error) {failures.push(error as Error);}
      await context.evaluateNested("for(let i=0;i<10;i++)effect(i);");
    }), "re-issue")}};}
  });
  const options = {extensions: [extension], grants: ["source:nested"], bindings: {effect: (i: number) => effects.push(i)}};
  const realm = createRealm({...options, budget: new Budget({maxSteps: 60})});
  let snapshot;
  try {
    await expect(realm.evaluate("nested();")).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
  } finally {await realm.close();}
  expect(effects.length).toBeGreaterThan(0); expect(effects.length).toBeLessThan(10);
  const restored = createRealm({...options, snapshot});
  // Nested failures remain terminal even when the host catches them; recovery
  // must still finish the subsequent saved guest work before reporting one.
  try {await expect(restored.evaluate("return 1;")).rejects.toThrow(failures[0].message);}
  finally {await restored.close();}
  expect(effects).toEqual(Array.from({length: 10}, (_, i) => i));
  expect(failures[1]).toMatchObject({name: failures[0].name, message: failures[0].message});
});
