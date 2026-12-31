import {setImmediate} from "node:timers/promises";
import {expect, it, vi} from "vitest";
import {createRealm} from "./realm.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([undefined, "after-prefix", "operation"] as const)("closes restored pending callbacks (%s)", async mode => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const options = mode === "operation" ? {callbackScheduling: "after-prefix" as const} : {};
  const callbackScheduling = mode === "operation" ? undefined : mode;
  const outer = declareHostOperation(async (callback: () => Promise<unknown>) => {
    const pending = realm.startCallback(callback);
    await pending.synchronous;
    entered();
    return await pending.result;
  }, "re-issue", options);
  let realm = createRealm({callbackScheduling, bindings: {outer}});
  let execution = realm.evaluate("await outer(async () => await new Promise(() => {}));").catch(error => error);
  try {
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await realm.pause();
    const snapshot = JSON.parse(await dump(realm));
    await realm.close(); await execution;
    ready = new Promise<void>(resolve => {entered = resolve;});
    realm = createRealm({snapshot, callbackScheduling, bindings: {outer}});
    execution = realm.evaluate("return 0;").catch(error => error);
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await realm.close(); await execution;
  } finally {await realm.close(); await execution;}
});

it.each(["object", "shared", "error"] as const)("captures restored pending callback settlements (%s)", async kind => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const seen: unknown[] = [];
  const outer = declareHostOperation(async (callback: () => Promise<unknown>, mutate: () => Promise<unknown>) => {
    try {seen.push(await callback());} catch (error) {seen.push(error);}
    await mutate();
    entered();
    return new Promise(() => {});
  }, "re-issue");
  let realm = createRealm({bindings: {outer, inner: declareHostOperation(() => {
    entered(); return new Promise(() => {});
  }, "re-issue")}});
  let execution = realm.evaluate(`let value = ${kind === "shared" ? "new SharedArrayBuffer(4)" : kind === "error" ? 'new TypeError("bad")' : "{n: 1}"};
    await outer(async () => {await inner(); ${kind === "error" ? "throw" : "return"} value;}, () => {value.n = 99;});`).catch(error => error);
  try {
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await setImmediate(); await realm.pause();
    const snapshot = JSON.parse(await dump(realm));
    await realm.close(); await execution;
    seen.length = 0;
    ready = new Promise<void>(resolve => {entered = resolve;});
    realm = createRealm({snapshot, bindings: {outer, inner: declareHostOperation(() => Promise.resolve(), "re-issue")}});
    execution = realm.evaluate("return 0;").catch(error => error);
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await setImmediate(); await realm.pause();
    const again = JSON.parse(await dump(realm));
    await realm.close(); await execution;
    realm = createRealm({snapshot: again, bindings: {
      outer: declareHostOperation(async (callback: () => Promise<unknown>, mutate: () => Promise<unknown>) => {
        try {seen.push(await callback());} catch (error) {seen.push(error);}
        await mutate();
      }, "re-issue"),
      inner: declareHostOperation(() => Promise.resolve(), "re-issue")
    }});
    expect(await realm.evaluate("return 7;")).toMatchObject({ok: true, returnValue: 7});
    if (kind === "error") expect(seen.map(value => value instanceof TypeError)).toEqual([true, true]);
    else if (kind === "shared") expect(seen.map(value => (value as SharedArrayBuffer).byteLength)).toEqual([4, 4]);
    else expect(seen).toEqual([{n: 1}, {n: 1}]);
  } finally {await realm.close(); await execution;}
});

it.each([undefined, "after-prefix", "operation"] as const)("restores a completed callback inside a pending realm operation (%s)", async mode => {
  const callbackScheduling = mode === "operation" ? undefined : mode;
  const operationOptions = mode === "operation" ? {callbackScheduling: "after-prefix" as const} : {};
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const log = vi.fn();
  const original = createRealm({callbackScheduling, sink: {log, error: vi.fn()}, bindings: {
    read: declareHostOperation(async (callback: (value: number) => Promise<number>) => {
      expect(await callback(3)).toBe(4); entered(); return new Promise<number>(() => {});
    }, "re-issue", operationOptions)
  }});
  const execution = original.evaluate('let count=0;let answer=await read(value=>{console.log("callback");return value+(++count)});').catch(error => error);
  let snapshot;
  try {await Promise.race([ready, execution.then(result => {throw result;})]); await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const read = declareHostOperation(async (callback: (value: number) => Promise<number>) => (await callback(3)) + 10, "re-issue", operationOptions);
  const restored = createRealm({snapshot, bindings: {read}, sink: {log, error: vi.fn()}});
  try {
    expect(await restored.evaluate('return [count,answer];')).toMatchObject({ok: true, returnValue: [1, 14]});
    expect(log).toHaveBeenCalledExactlyOnceWith("callback");
  } finally {await restored.close();}
});

it.each([undefined, "after-prefix"] as const)("restores an async realm callback awaiting another host call (%s)", async callbackScheduling => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const outer = declareHostOperation(async (callback: () => Promise<number>) => (await callback()) + 10, "re-issue");
  const original = createRealm({callbackScheduling, bindings: {outer,
    inner: declareHostOperation(() => {entered(); return new Promise<number>(() => {});}, "re-issue")
  }});
  const execution = original.evaluate('let count=0;let answer=await outer(async()=>{count++;await inner();count++;return count});').catch(error => error);
  let snapshot;
  try {await Promise.race([ready, execution.then(result => {throw result;})]); await setImmediate(); await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, bindings: {outer, inner: declareHostOperation(() => Promise.resolve(7), "re-issue")}});
  try {expect(await restored.evaluate('return [count,answer];')).toMatchObject({ok: true, returnValue: [2, 12]});}
  finally {await restored.close();}
});


it("preserves completed callback work after the host releases its handle", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({bindings: {read: declareHostOperation(async (callback: () => Promise<number>) => {
    expect(await callback()).toBe(1); original.releaseCallback(callback); entered();
    return new Promise<number>(() => {});
  }, "re-issue")}});
  const execution = original.evaluate('let count=0;let answer=await read(()=>++count);').catch(error => error);
  let snapshot;
  try {await Promise.race([ready, execution.then(result => {throw result;})]); await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, bindings: {read: declareHostOperation(async (callback: () => Promise<number>) => {
    const result=await callback(); restored.releaseCallback(callback); return result+10;
  }, "re-issue")}});
  try {
    expect(await restored.evaluate('return [count,answer];')).toMatchObject({ok:true,returnValue:[1,11]});
    await dump(restored);
  } finally {await restored.close();}
});

it.each([false, true])("rejects changed callback arguments without entering guest catch (startCallback=%s)", async startCallback => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  const original = createRealm({bindings: {read: declareHostOperation(async (callback: (value:number)=>Promise<number>)=>{
    await callback(3);entered();return new Promise<number>(()=>{});
  },"re-issue")}});
  const execution=original.evaluate('let count=0;try{await read(x=>{count++;return x})}catch{count=99}').catch(error=>error);
  let snapshot;
  try{await Promise.race([ready, execution.then(result => {throw result;})]);await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  let prefix: Promise<void> | undefined;
  const restored=createRealm({snapshot,bindings:{read:declareHostOperation((callback:(value:number)=>Promise<number>)=>{
    if (!startCallback) return callback(4);
    const started = restored.startCallback(callback, {args: [4]});
    prefix = started.synchronous;
    return started.result;
  },"re-issue")}});
  try{
    await expect(restored.evaluate('return count;')).rejects.toThrow('Host callback arguments changed');
    if (startCallback) await expect(prefix).rejects.toThrow('Host callback arguments changed');
  }
  finally{await restored.close();}
});

it.each([undefined, "after-prefix"] as const)("recaptures an async callback before and after it settles (%s)", async callbackScheduling => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered=resolve;});
  const outer = declareHostOperation(async (callback:()=>Promise<number>)=>{await callback();entered();return new Promise<number>(()=>{});},"re-issue");
  const inner = declareHostOperation(()=>{entered();return new Promise<number>(()=>{});},"re-issue");
  let realm=createRealm({callbackScheduling,bindings:{outer,inner}});
  let execution=realm.evaluate('let count=0;let answer=await outer(async()=>{count++;await inner();return ++count});').catch(error=>error);
  let snapshot;
  try {
    await Promise.race([ready, execution.then(result => {throw result;})]);await setImmediate();await realm.pause();snapshot=JSON.parse(await dump(realm));
    await realm.close();await execution;
    ready=new Promise<void>(resolve=>{entered=resolve;});
    realm=createRealm({snapshot,bindings:{outer,inner}});
    execution=realm.evaluate('return 0;').catch(error=>error);
    await Promise.race([ready, execution.then(result => {throw result;})]);await setImmediate();await realm.pause();snapshot=JSON.parse(await dump(realm));
    await realm.close();await execution;
    ready=new Promise<void>(resolve=>{entered=resolve;});
    realm=createRealm({snapshot,bindings:{outer,inner:declareHostOperation(()=>Promise.resolve(7),"re-issue")}});
    execution=realm.evaluate('return 0;').catch(error=>error);
    await Promise.race([ready, execution.then(result => {throw result;})]);await setImmediate();await realm.pause();snapshot=JSON.parse(await dump(realm));
    await realm.close();await execution;
    realm=createRealm({snapshot,bindings:{outer:declareHostOperation(async(callback:()=>Promise<number>)=>(await callback())+10,"re-issue"),inner:declareHostOperation(()=>Promise.resolve(7),"re-issue")}});
    expect(await realm.evaluate('return [count,answer];')).toMatchObject({ok:true,returnValue:[2,12]});
  } finally {await realm.close();await execution;}
});

it("preserves callbacks returned by callbacks and their realm ownership", async () => {
  let entered!: () => void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=createRealm({bindings:{read:declareHostOperation(async(callback:()=>Promise<()=>Promise<number>>)=>{
    const nested=await callback();expect(await nested()).toBe(1);
    original.releaseCallback(nested);original.releaseCallback(callback);entered();
    return new Promise<number>(()=>{});
  },"re-issue")}});
  const execution=original.evaluate('let count=0;let answer=await read(()=>()=>++count);').catch(error=>error);
  let snapshot;
  try{await Promise.race([ready, execution.then(result => {throw result;})]);await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  const restored=createRealm({snapshot,bindings:{read:declareHostOperation(async(callback:()=>Promise<()=>Promise<number>>)=>{
    const nested=await callback();const answer=await nested();
    restored.releaseCallback(nested);restored.releaseCallback(callback);return answer+10;
  },"re-issue")}});
  try{expect(await restored.evaluate('return [count,answer];')).toMatchObject({ok:true,returnValue:[1,11]});}
  finally{await restored.close();}
});

it.each([false,true])("preserves thrown Error brands at the host callback boundary (async=%s)", async asynchronous => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const seen:boolean[]=[];
  const original=createRealm({bindings:{read:declareHostOperation(async(callback:()=>Promise<unknown>)=>{
    try{await callback()}catch(error){seen.push(error instanceof TypeError)}
    entered();return new Promise<number>(()=>{});
  },"re-issue")}});
  const execution=original.evaluate(`let count=0;let answer=await read(${asynchronous?'async ':''}()=>{count++;throw new TypeError("bad")});`).catch(error=>error);
  let snapshot;
  try{await Promise.race([ready, execution.then(result => {throw result;})]);await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  const restored=createRealm({snapshot,bindings:{read:declareHostOperation(async(callback:()=>Promise<unknown>)=>{
    try{await callback()}catch(error){seen.push(error instanceof TypeError)}
    return 7;
  },"re-issue")}});
  try{
    expect(await restored.evaluate('return [count,answer];')).toMatchObject({ok:true,returnValue:[1,7]});
    expect(seen).toEqual([true,true]);
  }finally{await restored.close();}
});


it("retains shared storage allocated only inside a completed callback", async () => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const realm=createRealm({bindings:{read:declareHostOperation(async(callback:()=>Promise<SharedArrayBuffer>)=>{
    const buffer=await callback();new Int32Array(buffer)[0]=7;entered();return new Promise(()=>{});
  },"re-issue")}});
  const execution=realm.evaluate('let count=0;let value=await read(()=>{count++;return new SharedArrayBuffer(4)});').catch(error=>error);
  let snapshot;
  try{await Promise.race([ready, execution.then(result => {throw result;})]);await realm.pause();snapshot=JSON.parse(await dump(realm));}
  finally{await realm.close();await execution;}
  const restored=createRealm({snapshot,bindings:{read:declareHostOperation(async(callback:()=>Promise<SharedArrayBuffer>)=>{
    const view=new Int32Array(await callback());expect(view[0]).toBe(7);view[0]+=2;return view[0];
  },"re-issue")}});
  try{expect(await restored.evaluate('return [count,value]')).toMatchObject({ok:true,returnValue:[1,9]});}
  finally{await restored.close();}
});

it.each([undefined, 2])("preserves a new callback handle after the previous export was revoked (limit=%s)", async limit => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=createRealm({limits: {callbacks: limit}, bindings:{read:declareHostOperation(async(callback:()=>Promise<()=>Promise<number>>)=>{
    for(let i=1;i<=2;i++){const nested=await callback();expect(await nested()).toBe(i);original.releaseCallback(nested)}
    original.releaseCallback(callback);entered();return new Promise<number>(()=>{});
  },"re-issue")}});
  const execution=original.evaluate('let count=0;const nested=()=>++count;let answer=await read(()=>nested);').catch(error=>error);
  let snapshot;
  try{await Promise.race([ready, execution.then(result => {throw result;})]);await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  const restored=createRealm({snapshot,limits: {callbacks: limit},bindings:{read:declareHostOperation(async(callback:()=>Promise<()=>Promise<number>>)=>{
    let answer=0;
    for(let i=1;i<=2;i++){const nested=await callback();answer+=await nested();restored.releaseCallback(nested)}
    restored.releaseCallback(callback);return answer;
  },"re-issue")}});
  try{expect(await restored.evaluate('return [count,answer];')).toMatchObject({ok:true,returnValue:[2,3]});}
  finally{await restored.close();}
});
