import {expect, it} from "vitest";
import {run} from "./run.js";
import {dump, dumpCurrent} from "./dump.js";
import {restore} from "./restore.js";
import {Budget} from "./interp/budget.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([
  {
    name:"top-level loop",
    source:`let total=0;for(let index=0;index<200;index++) total+=index;
      const value=await wait();return total+value;`,
    expected:19907
  },
  {
    name:"closures and shared object identity",
    source:`const state={total:0};const alias=state;const read=()=>state.total;
      for(let index=0;index<200;index++) state.total+=index;
      const value=await wait();return [read()+value,alias===state];`,
    expected:[19907,true]
  },
  {
    name:"partial binary expression",
    source:`function work(){let total=0;for(let index=0;index<200;index++) total+=index;return total}
      return work() + await wait();`,
    expected:19907
  },
  {
    name:"nested async call",
    source:`async function inner(){let total=0;for(let index=0;index<200;index++) total+=index;
      return total+await wait()}
      return await inner();`,
    expected:19907
  },
  {
    name:"pending finally completion",
    source:`const events=[];async function inner(){let total=0;
      for(let index=0;index<200;index++) total+=index;
      try{return total+await wait()}finally{events.push("finally")}}
      return [await inner(),events];`,
    expected:[19907,["finally"]]
  }
])("resumes $name within a budget smaller than its completed prefix", async ({source,expected}) => {
  let resolve!: (value:number)=>void;
  const pending=new Promise<number>(done=>{resolve=done});
  const execution=run(source,{bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
  const checkpoint=JSON.parse(await dump(execution));
  resolve(7);
  await expect(execution).resolves.toMatchObject({ok:true,returnValue:expected});
  const budget=new Budget({maxSteps:50});
  await expect(run(source,{
    snapshot:restore(checkpoint,{source}),budget,
    bindings:{wait:declareHostOperation(()=>Promise.resolve(7),"re-issue")}
  })).resolves.toMatchObject({ok:true,returnValue:expected});
});

it("checkpoints a restored run at its next await and restores it again", async () => {
  const source = `let total=0;for(let i=0;i<200;i++)total+=i;
    total+=await read();total+=await read();return total`;
  let finish!: (value:number)=>void;
  let calls=0;
  const original=run(source,{bindings:{read:declareHostOperation(()=>++calls===1
    ?new Promise<number>(resolve=>{finish=resolve}):Promise.resolve(2),"re-issue")}});
  const first=JSON.parse(await dump(original));
  finish(1);
  await expect(original).resolves.toMatchObject({returnValue:19903});
  calls=0;
  let waiting!:()=>void;
  const suspended=new Promise<void>(resolve=>{waiting=resolve});
  const resumed=run(source,{snapshot:first,budget:new Budget({maxSteps:60}),bindings:{
    read:declareHostOperation(()=>++calls===1?Promise.resolve(3):new Promise<number>(resolve=>{
      finish=resolve;waiting();
    }),"re-issue")
  }});
  let second:string|undefined;
  await suspended;
  const checkpoint=dump(resumed).then(value=>{second=value});
  await new Promise<void>(resolve=>setImmediate(resolve));
  const captured=second;
  finish(4);
  await resumed;
  await checkpoint;
  expect(captured).toBeTypeOf("string");
  const final=run(source,{snapshot:JSON.parse(captured!),budget:new Budget({maxSteps:40}),bindings:{
    read:declareHostOperation(()=>Promise.resolve(5),"re-issue")
  }});
  await expect(final).resolves.toMatchObject({returnValue:19908});
});

it("continues random state and sends only new console output to the restored sink", async () => {
  const source=`const first=Math.random();console.log("prefix");await wait();
    console.log("tail");return [first,Math.random()]`;
  let finish!:()=>void;
  const liveLog:string[]=[];
  const original=run(source,{randomSeed:42,sink:{log:value=>liveLog.push(value),error:()=>{}},bindings:{
    wait:declareHostOperation(()=>new Promise<void>(resolve=>{finish=resolve}),"re-issue")
  }});
  const snapshot=JSON.parse(await dump(original));
  finish();
  const result=await original;
  const restoredLog:string[]=[];
  const resumed=await run(source,{snapshot,sink:{log:value=>restoredLog.push(value),error:()=>{}},bindings:{
    wait:declareHostOperation(()=>Promise.resolve(),"re-issue")
  }});
  expect(resumed).toMatchObject({ok:true,returnValue:result.ok?result.returnValue:undefined});
  expect(liveLog).toEqual(["prefix","tail"]);
  expect(restoredLog).toEqual(["tail"]);
});

it("rejects opaque interpreter callbacks instead of writing an unrestorable execution frame", async () => {
  const {createSandboxClosure, createSandboxPromise} = await import("./interp/values.js");
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {finish = resolve;});
  const execution = run("await wait();return 1", {bindings: {
    wait: createSandboxClosure({call: () => createSandboxPromise(pending), name: "wait", async: true})
  }});
  try {
    await expect(dump(execution)).rejects.toThrow("Cannot serialize host reference");
  } finally {
    finish();
    await execution;
  }
});

it("resumes the exported entry point without executing its completed prefix", async () => {
  const source = `export default async function main(add) {
    let total=0;for(let i=0;i<200;i++)total+=i;
    return total+add+await wait();
  }`;
  let finish!: (value: number) => void;
  const original = run(source, {entryPointArgs: [5], bindings: {
    wait: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve;}), "re-issue")
  }});
  const checkpoint = await dump(original);
  finish(7);
  await expect(original).resolves.toMatchObject({returnValue: 19912});
  await expect(run(source, {snapshot: JSON.parse(checkpoint), entryPointArgs: [5], budget: new Budget({maxSteps: 50}), bindings: {
    wait: declareHostOperation(() => Promise.resolve(7), "re-issue")
  }})).resolves.toMatchObject({returnValue: 19912});
});

it.each([
  {name: "root catch", source: 'try { await wait(); } catch(e) { return e.name; }', expected: "AbortError"},
  {name: "inner cancellation owner", source: 'async function inner(){try {await wait()}catch{return "handled"}} return await inner()', expected: "handled"}
])("preserves $name when cancelling a restored wait", async ({source, expected}) => {
  let finish!: () => void;
  const original = run(source, {bindings: {
    wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve;}), "re-issue")
  }});
  const checkpoint = await dump(original);
  finish();
  await original;
  const controller = new AbortController();
  let started!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => {started = resolve;});
  const resumed = run(source, {snapshot: JSON.parse(checkpoint), signal: controller.signal, bindings: {
    wait: declareHostOperation(() => new Promise<void>(resolve => {release = resolve; started();}), "re-issue")
  }});
  await waiting;
  controller.abort();
  try {
    await expect(resumed).resolves.toMatchObject({ok: true, returnValue: expected});
  } finally {release();}
});

it.each(["settled", "waiting"])("preserves cancellation ownership of a %s async result across restores", async phase => {
  const source = `const events=[];
    async function inner(){${phase === "waiting" ? "try{await wait()}catch{}" : ""}return "inner-ok"}
    const result=inner();
    try{await wait()}catch{events.push("caught")}
    try{events.push(await result)}catch{events.push("await-result-threw")}
    return events;`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for (let cycle=0;cycle<3;cycle++) {
    const controller=new AbortController();
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    const execution=run(source,{snapshot,signal:controller.signal,bindings:{
      wait:declareHostOperation(()=>pending,"re-issue")
    }});
    const saved=await dump(execution);
    controller.abort(new Error("stop"));
    try {await expect(execution).resolves.toMatchObject({ok:true,returnValue:["caught","inner-ok"]});}
    finally {release();}
    snapshot=JSON.parse(saved);
  }
});

it.each([
  {name:"disposable stack", setup:"const stack=new AsyncDisposableStack();stack.defer(async()=>{try{await wait()}catch{}});const disposed=stack.disposeAsync()"},
  {name:"async iterator", setup:"async function* values(){try{yield 1}finally{try{await wait()}catch{}}}const iterator=values();await iterator.next();const disposed=iterator[Symbol.asyncDispose]()"}
])("preserves cancellation ownership of a pending $name disposal", async ({setup}) => {
  const source=`const events=[];${setup};try{await wait()}catch{events.push('caught')}
    try{await disposed;events.push('disposed')}catch{events.push('dispose-threw')}return events`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for(let cycle=0;cycle<3;cycle++) {
    const controller=new AbortController();
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => {entered=resolve;});
    let waitCalls = 0;
    const execution=run(source,{snapshot,signal:controller.signal,bindings:{wait:declareHostOperation(()=>{if (++waitCalls===2) entered();return pending;},"re-issue")}});
    await waiting;
    const saved=await dump(execution);
    controller.abort(new Error("stop"));
    try{await expect(execution).resolves.toMatchObject({ok:true,returnValue:["caught","disposed"]});}
    finally{release();}
    snapshot=JSON.parse(saved);
  }
});

it("resumes a single await-using declaration while its disposer waits", async () => {
  const source = 'await using resource = { [Symbol.asyncDispose]: () => wait() };';
  let finish!: () => void;
  const original = run(source, {bindings: {
    wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve;}), "re-issue")
  }});
  const checkpoint = await dump(original);
  finish();
  await expect(original).resolves.toMatchObject({ok: true});
  await expect(run(source, {snapshot: JSON.parse(checkpoint), bindings: {
    wait: declareHostOperation(() => Promise.resolve(), "re-issue")
  }})).resolves.toMatchObject({ok: true});
});

it("resumes an async callback inside its pending host operation without repeating guest work", async () => {
  const source = `return await apply(async () => {
    let total=0;for(let i=0;i<200;i++)total+=i;
    return total+await wait();
  });`;
  let finish!: (value: number) => void;
  const apply = declareHostOperation(async (callback: () => Promise<unknown>) => await callback(), "re-issue");
  const original = run(source, {bindings: {
    apply, wait: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve;}), "re-issue")
  }});
  const checkpoint = await dump(original);
  finish(7);
  await expect(original).resolves.toMatchObject({returnValue: 19907});
  await expect(run(source, {snapshot: JSON.parse(checkpoint), budget: new Budget({maxSteps: 60}), bindings: {
    apply, wait: declareHostOperation(() => Promise.resolve(7), "re-issue")
  }})).resolves.toMatchObject({returnValue: 19907});
});

it("restores a completed run without executing source again", async () => {
  const source = 'let total=0;for(let i=0;i<200;i++)total+=i;console.log("done");return {total,missing:undefined}';
  const original = await run(source, {sink: {log: () => {}, error: () => {}}});
  const checkpoint = await dump(original);
  const output: string[] = [];
  await expect(run(source, {snapshot: JSON.parse(checkpoint), budget: new Budget({maxSteps: 50}),
    sink: {log: value => output.push(value), error: () => {}}})).resolves.toMatchObject({
      ok: true, returnValue: {total: 19900, missing: undefined}
    });
  expect(output).toEqual([]);
});

it("accounts for bindings retained by a completed execution frame", async () => {
  const {measureSandboxData} = await import("./interp/values.js");
  const result = await run('const retained="x".repeat(2000);return 1');
  expect(result).toMatchObject({ok: true, returnValue: 1});
  expect(measureSandboxData([result.snapshot.execution])).toBeGreaterThanOrEqual(2000);
});

it.each(["sync", "async"])("captures an ignored %s callback before its host operation settles", async kind => {
  const source=`let calls=0;const value=await withCb(${kind === "async" ? "async " : ""}(x)=>{calls++;return x*2});return [value,calls]`;
  let release!: (value:number)=>void;
  const pending=new Promise<number>(resolve=>{release=resolve;});
  let started!:()=>void;
  const entered=new Promise<void>(resolve=>{started=resolve;});
  const execution=run(source,{bindings:{withCb:declareHostOperation((callback:(value:number)=>Promise<number>)=>{
    void callback(3);started();return pending;
  },"re-issue")}});
  let captured: string | undefined;
  let failure: unknown;
  const capture=dump(execution).then(value=>{captured=value;},error=>{failure=error;});
  try {
    await entered;
    // A callback may cross more than one host turn before reaching a stable checkpoint.
    await capture;
    expect(failure).toBeUndefined();
    expect(captured).toBeTypeOf("string");
  } finally {release(7);await execution;await capture;}
  await expect(run(source,{snapshot:JSON.parse(captured!),bindings:{
    withCb:declareHostOperation(async (callback:(value:number)=>Promise<number>)=>{
      expect(await callback(3)).toBe(6);return 7;
    },"re-issue")
  }})).resolves.toMatchObject({ok:true,returnValue:[7,1]});
});

it.each(["capture", "replay", "current"] as const)("captures a parked run on demand with %s and includes completed callbacks", async mode => {
  const source = "let calls=0;await withCb(()=>{let sum=0;for(let i=0;i<200;i++)sum+=i;return ++calls});return calls";
  let callback!: () => Promise<number>;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {finish=resolve;});
  const execution = run(source,{bindings:{withCb:declareHostOperation((cb:()=>Promise<number>)=>{
    callback=cb;entered();return pending;
  },"re-issue")}});
  const captures: Promise<unknown>[]=[];
  let checkpoint: string | undefined;
  try {
    await ready;
    await new Promise<void>(resolve=>setImmediate(resolve));
    for(let index=0;index<2;index++) {
      checkpoint=undefined;
      const captured=(index === 0 ? dump(execution) : mode === "current" ? dumpCurrent(execution) : dump(execution,{mode})).then(value=>{checkpoint=value;});
      captures.push(captured);
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(checkpoint).toBeTypeOf("string");
      if(index===0) expect(await callback()).toBe(1);
    }
  } finally {finish();await execution;await Promise.all(captures);}
  await expect(run(source,{snapshot:JSON.parse(checkpoint!),budget:new Budget({maxSteps:40}),bindings:{
    withCb:declareHostOperation(async (cb:()=>Promise<number>)=>{expect(await cb()).toBe(1);},"re-issue")
  }})).resolves.toMatchObject({ok:true,returnValue:1});
});

it.each(["async", "promise"])("captures a parked run while an external %s callback finishes", async kind => {
  const source=`let calls=0;await withCb(${kind === "async" ? "async " : ""}()=>{
    calls++;return ${kind === "async" ? "calls" : "Promise.resolve(calls)"};});return calls`;
  let callback!:()=>Promise<number>;
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const execution=run(source,{bindings:{withCb:declareHostOperation((cb:()=>Promise<number>)=>{
    callback=cb;entered();return pending;
  },"re-issue")}});
  let checkpoint: string | undefined;
  let captured: Promise<unknown> | undefined;
  try {
    await ready;
    await new Promise<void>(resolve=>setImmediate(resolve));
    const result=callback();
    captured=dump(execution).then(value=>{checkpoint=value;});
    expect(await result).toBe(1);
    await new Promise<void>(resolve=>setImmediate(resolve));
    expect(checkpoint).toBeTypeOf("string");
  } finally {finish();await execution;await captured;}
  await expect(run(source,{snapshot:JSON.parse(checkpoint!),bindings:{
    withCb:declareHostOperation(async (cb:()=>Promise<number>)=>{expect(await cb()).toBe(1);},"re-issue")
  }})).resolves.toMatchObject({ok:true,returnValue:1});
});

it.each([
  {kind: "await", tail: "return total+await wait();"},
  {kind: "handler", tail: "return total+await wait().then(value=>value);"},
  {kind: "passthrough", tail: "return total+await wait().then();"},
  {kind: "species", tail: "class P extends Promise{};const p=wait();p.constructor={[Symbol.species]:P};return total+await p.then(value=>value);"}
].flatMap(example => [false, true].flatMap(restored => [false, true].map(settled => ({...example, restored, settled})))))(
  "keeps the $kind frame when paused (restored=$restored, settled=$settled)", async ({tail, restored, settled}) => {
    const source = "let total=0;for(let i=0;i<200;i++)total+=i;"+tail;
    let snapshot;
    if (restored) {
      let finish!: (value: number) => void;
      const pending = new Promise<number>(resolve => {finish=resolve;});
      const original = run(source, {bindings: {wait: declareHostOperation(() => pending, "re-issue")}});
      try { snapshot = JSON.parse(await dump(original)); }
      finally { finish(7); await original; }
    }
    let finish!: (value: number) => void;
    const pending = new Promise<number>(resolve => {finish=resolve;});
    const execution = run(source, {snapshot,
      ...(restored ? {budget: new Budget({maxSteps: 200})} : {}),
      bindings: {wait: declareHostOperation(() => pending, "re-issue")}});
    let checkpoint;
    try {
      await dump(execution);
      await execution.pause();
      if (settled) {
        finish(7);
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      checkpoint = JSON.parse(await dump(execution));
      expect(checkpoint.execution).toMatchObject({kind: "ref", id: expect.any(Number)});
      expect(execution.executionState).toBe("paused");
    } finally {
      finish(7);
      if (execution.executionState === "paused") execution.resume();
      await execution;
    }
    await expect(run(source, {snapshot: checkpoint, budget: new Budget({maxSteps: 200}),
      bindings: {wait: declareHostOperation(() => Promise.resolve(7), "re-issue")}
    })).resolves.toMatchObject({ok: true, returnValue: 19907});
  }
);


it.each([false, true])("preserves queued reaction order after a paused checkpoint (reverse=%s)", async reverse => {
  const source = `const log=[];const a=wait(0);const b=wait(1);
    a.then(()=>log.push('a'));b.then(()=>log.push('b'));
    await gate();await Promise.all([a,b]);return log`;
  const finish: Array<() => void> = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => {release=resolve;});
  const execution = run(source, {bindings: {
    wait: declareHostOperation((index: number) => new Promise<void>(resolve => {finish[index]=resolve;}), "re-issue"),
    gate: declareHostOperation(() => gate, "re-issue")
  }});
  let snapshot;
  try {
    await dump(execution);
    await execution.pause();
    finish[reverse ? 1 : 0]();
    finish[reverse ? 0 : 1]();
    await new Promise<void>(resolve => setImmediate(resolve));
    snapshot = JSON.parse(await dump(execution));
  } finally {
    for (const resolve of finish) resolve();
    release();
    if (execution.executionState === "paused") execution.resume();
  }
  const expected = reverse ? ["b", "a"] : ["a", "b"];
  await expect(execution).resolves.toMatchObject({returnValue: expected});
  await expect(run(source, {snapshot, bindings: {
    wait: declareHostOperation(() => Promise.resolve(), "re-issue"),
    gate: declareHostOperation(() => Promise.resolve(), "re-issue")
  }})).resolves.toMatchObject({returnValue: expected});
});
