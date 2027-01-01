import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const targets = [
  {kind: "object", target: "{value:7}", read: "ref.deref()?.value", expected: 7},
  {kind: "symbol", target: "Symbol('kept')", read: "ref.deref()?.description", expected: "kept"}
];

it.each(targets.flatMap(target => ["run", "extension", "module"].flatMap(mode =>
  ["pause", "budget"].map(stop => ({...target, mode, stop})))))(
  "keeps a $kind target in the interrupted job ($mode, $stop)", async ({target, read, expected, mode, stop}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `const ref=new WeakRef(${target});mark();for(let i=0;i<8;i++){}
      ${mode === "module" ? "export const answer=" : "return "}${read};`;
    let budget = new Budget(), steps = 0;
    const mark = vi.fn(() => {steps = budget.stepsUsed;});
    const baseline = await run(source, {...options, budget, bindings: {mark}});
    expect(baseline.ok).toBe(true);
    expect(mode === "module" ? baseline.returnValue.answer : baseline.returnValue).toBe(expected);
    budget = new Budget(stop === "budget" ? {maxSteps: steps + 1} : {});
    const paused = Promise.withResolvers<void>();
    mark.mockImplementation(() => {paused.resolve();});
    mark.mockClear();
    const task = run(source, {...options, budget, bindings: {mark}});
    let snapshot;
    if (stop === "budget") {
      await expect(task).rejects.toMatchObject({budget: "steps"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    } else {
      await paused.promise;
      try {await task.pause(); snapshot = JSON.parse(await dump(task));}
      finally {task.resume(); expect((await task).ok).toBe(true);}
    }
    expect(mark).toHaveBeenCalledOnce();
    mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
    for (let fork=0;fork<2;fork++) {
      const restored = await run(source, {...options, snapshot: structuredClone(snapshot), bindings: {mark}});
      expect(restored.ok).toBe(true);
      expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toBe(expected);
    }
  }
);

it.each(targets.flatMap(target => [false,true].flatMap(classicScripts =>
  ["pause","budget"].map(stop => ({...target, classicScripts, stop})))))(
  "keeps a $kind target in a realm job (classic=$classicScripts, $stop)", async ({target, read, expected, classicScripts, stop}) => {
    const source = `var ref=new WeakRef(${target});mark();for(var i=0;i<8;i++){}var answer=${read};`;
    const readAnswer = `${classicScripts ? "" : "return "}answer;`;
    let budget = new Budget(), steps = 0;
    const mark = vi.fn(() => {steps=budget.stepsUsed;});
    let realm = createRealm({classicScripts, budget, bindings: {mark}});
    let snapshot;
    try {
      expect((await realm.evaluate(source)).ok).toBe(true);
      expect(await realm.evaluate(readAnswer)).toMatchObject({ok:true, returnValue:expected});
      await realm.close();
      budget = new Budget(stop === "budget" ? {maxSteps: steps + 1} : {});
      const paused = Promise.withResolvers<void>();
      mark.mockImplementation(() => {paused.resolve();});
      mark.mockClear();
      realm = createRealm({classicScripts, budget, bindings: {mark}});
      const task = realm.evaluate(source);
      if (stop === "budget") {
        await expect(task).rejects.toMatchObject({budget:"steps"});
        snapshot = JSON.parse(await dump(realm, {onFailure:"checkpoint"}));
      } else {
        await paused.promise;
        try {await realm.pause(); snapshot=JSON.parse(await dump(realm));}
        finally {realm.resume(); expect((await task).ok).toBe(true);}
      }
      await realm.close();
      expect(mark).toHaveBeenCalledOnce();
      mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
      for(let fork=0;fork<2;fork++) {
        realm=createRealm({snapshot:structuredClone(snapshot),bindings:{mark}});
        expect(await realm.evaluate(readAnswer)).toMatchObject({ok:true,returnValue:expected});
        await realm.close();
      }
    } finally {await realm.close();}
  }
);

it.each(["function", "async function", "reaction", "generator", "async generator"])(
  "keeps targets in a paused %s frame", async kind => {
    const body = "const ref=new WeakRef({value:7});mark();for(let i=0;i<8;i++){}return ref.deref()?.value;";
    const source = kind === "reaction" ? `return await Promise.resolve().then(()=>{${body}});`
      : kind === "function" ? `function f(){${body}}return f();`
      : kind === "async function" ? `async function f(){${body}}return await f();`
      : kind === "generator" ? `function* f(){${body}}return f().next().value;`
      : `async function* f(){${body}}return (await f().next()).value;`;
    const entered=Promise.withResolvers<void>();
    const task=run(source,{bindings:{mark:()=>{entered.resolve();}}});
    await entered.promise;
    let snapshot;
    try {await task.pause();snapshot=JSON.parse(await dump(task));}
    finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:7});}
    for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot:structuredClone(snapshot),bindings:{mark:()=>{
      throw new Error("Repeated frame prefix");
    }}})).toMatchObject({ok:true,returnValue:7});
  }
);

it("keeps targets through a second checkpoint and releases them at the guest await", async () => {
  const source=`const ref=new WeakRef({value:7});mark(1);
    function read(){for(let i=0;i<8;i++){}mark(2);return ref.deref()?.value;}
    const value=read();await wait();return value;`;
  let snapshot;
  for(let stop=1;stop<=2;stop++){
    const entered=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{mark:(index:number)=>{
      if(index<stop)throw new Error("Repeated checkpoint prefix");
      if(index===stop)entered.resolve();
    },wait:()=>undefined}});
    await entered.promise;
    try{
      await task.pause();snapshot=JSON.parse(await dump(task));
      const kept=Object.values(snapshot.heap).flatMap((node:any)=>node.kind==="guest-generator"&&node.keptTargets!==undefined?[node.keptTargets.id]:[]);
      expect(new Set(kept).size).toBe(1);
    } finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:7});}
  }
  const entered=Promise.withResolvers<void>(),waiting=Promise.withResolvers<void>();
  const task=run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated prefix")},wait:()=>{
    entered.resolve();return waiting.promise;
  }}});
  await entered.promise;
  try {
    await task.pause();
    const saved=JSON.parse(await dump(task));
    const weak=Object.values(saved.heap).find((node:any)=>node.kind==="guest-weakref") as any;
    expect(weak.target).toEqual({kind:"undefined"});
    expect(Object.values(saved.heap).filter((node:any)=>node.kind==="guest-generator"&&node.keptTargets!==undefined)).toEqual([]);
  } finally {task.resume();waiting.resolve();expect(await task).toMatchObject({ok:true,returnValue:7});}
});

it("preserves weak-map values reachable through the current job's kept target", async () => {
  const source=`let target={};const ref=new WeakRef(target),map=new WeakMap([[target,7]]);target=null;
    mark();for(let i=0;i<8;i++){}return map.get(ref.deref());`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:()=>{entered.resolve();}}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated prefix")}}})).toMatchObject({ok:true,returnValue:7});
});

it("rejects invalid saved job targets before resuming guest code", async () => {
  const source=`const registered=Symbol.for('registered'),ref=new WeakRef({value:7});mark();for(let i=0;i<8;i++){}return ref.deref()?.value;`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:()=>{entered.resolve();}}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:7});}
  for(const invalid of ["primitive","undefined","registered","completed"]){
    const saved=structuredClone(snapshot),heap=saved.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="guest-generator"&&node.keptTargets!==undefined)!;
    if(invalid==="completed")frame.state="done";
    else {
      const targets=heap[frame.keptTargets.id];
      if(invalid==="registered")expect(saved.bindings.registered).toMatchObject({kind:"ref"});
      targets.items=[invalid==="primitive"?7:invalid==="undefined"?{kind:"undefined"}:saved.bindings.registered];
    }
    await expect(run(source,{snapshot:saved,bindings:{mark:()=>{throw new Error("Repeated prefix")}}}),invalid).rejects.toThrow();
  }
});
