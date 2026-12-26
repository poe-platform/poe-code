import {expect,it,vi} from "vitest";
import {Budget} from "./interp/budget.js";
import {createRealm} from "./realm.js";
import {registerPendingHostCallPolicy} from "./snapshot/policy.js";
import {defineExtension} from "./extensions.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([undefined,"after-prefix"] as const)("resumes a realm awaiting a declared host operation (scheduling=%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const read=declareHostOperation(()=>{entered();return new Promise<number>(()=>{});},"re-issue");
  const log=vi.fn();
  const original=createRealm({callbackScheduling,bindings:{read},sink:{log,error:vi.fn()}});
  const execution=original.evaluate('let before=1;let answer;console.log("prefix");answer=await read();').catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const resumedRead=declareHostOperation(vi.fn(()=>Promise.resolve(7)),"re-issue");
  const restored=createRealm({snapshot,bindings:{read:resumedRead},sink:{log,error:vi.fn()}});
  try {
    expect(await restored.evaluate('return [before,answer]'))
      .toMatchObject({ok:true,returnValue:[1,7]});
    expect(resumedRead).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledExactlyOnceWith("prefix");
  } finally {await restored.close();}
});

it.each(["binding", "module"])("preserves repeated host waits and completed work through two realm restores (%s)", async kind => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const initial = vi.fn(() => 2);
  const log = vi.fn();
  const waiting = declareHostOperation(() => {entered(); return new Promise<number>(() => {});}, "re-issue");
  const options = (read: typeof waiting) => kind === "module"
    ? {modules: {host: {read, initial}}, sink: {log, error: vi.fn()}}
    : {bindings: {read, initial}, sink: {log, error: vi.fn()}};
  let realm = createRealm(options(waiting));
  let execution = realm.evaluate(`${kind === "module" ? 'import {read,initial} from "host";' : ''}
    let count = initial(); let answer; const shared = {value: 3};
    console.log("prefix"); answer = await read(shared, shared);
    count++; console.log("middle"); answer += await read(count);`).catch(error => error);
  try {
    await ready;
    for (let cycle = 0; cycle < 2; cycle++) {
      await realm.pause();
      const snapshot = JSON.parse(await dump(realm));
      await realm.close(); await execution;
      let invocation = 0;
      const read = declareHostOperation(vi.fn((...args: unknown[]) => {
        invocation++;
        if (cycle === 0 && invocation === 1) {
          expect(args[0]).toEqual({value: 3}); expect(args[0]).toBe(args[1]);
          return Promise.resolve(7);
        }
        expect(args).toEqual([3]);
        if (cycle === 0) {entered(); return new Promise<number>(() => {});}
        return Promise.resolve(11);
      }), "re-issue");
      ready = new Promise<void>(resolve => {entered = resolve;});
      realm = createRealm({snapshot, ...options(read)});
      execution = realm.evaluate('return [count,answer];').catch(error => error);
      if (cycle === 0) await ready;
      else expect(await execution).toMatchObject({ok: true, returnValue: [3, 18]});
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 2 : 1);
    }
    expect(initial).toHaveBeenCalledOnce();
    expect(log.mock.calls).toEqual([["prefix"], ["middle"]]);
  } finally {await realm.close(); await execution;}
});

it("resumes a rejected realm operation through catch and finally", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({bindings: {read: declareHostOperation(() => {
    entered(); return new Promise(() => {});
  }, "re-issue")}});
  const execution = original.evaluate('let events=[];try{await read()}catch(e){events.push(e instanceof TypeError,e.message)}finally{events.push("finally")}').catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, bindings: {read: declareHostOperation(() => Promise.reject(new TypeError("failed")), "re-issue")}});
  try {expect(await restored.evaluate('return events;')).toMatchObject({ok: true, returnValue: [true, "failed", "finally"]});}
  finally {await restored.close();}
});

it("reconciles an effectful realm operation without issuing it twice", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({bindings: {write: declareHostOperation(() => {
    entered(); return new Promise<number>(() => {});
  }, "read-side-effect")}});
  const execution = original.evaluate('let answer=await write("value");').catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const write = declareHostOperation(vi.fn(() => {throw new Error("Must reconcile");}), "read-side-effect");
  const reconcile = vi.fn(request => ({...request, outcome: {status: "fulfilled" as const, value: 17}}));
  const restored = createRealm({snapshot, bindings: {write}, hostCallResumeProvider: reconcile});
  try {
    expect(await restored.evaluate('return answer;')).toMatchObject({ok: true, returnValue: 17});
    expect(write).not.toHaveBeenCalled(); expect(reconcile).toHaveBeenCalledOnce();
  } finally {await restored.close();}
});


it.each([false, true])("keeps declared operations usable with owned live objects (async=%s)", async asynchronous => {
  const extension = defineExtension({manifest: {version: 1, name: "live", globals: ["object", "read"]}, setup(context) {
    const object = context.createHostObject({properties: {value: {get: () => 42}}});
    return {globals: {object, read: declareHostOperation((value: unknown) => {
      expect(value).toBe(object);
      return asynchronous ? Promise.resolve(object) : object;
    }, "re-issue")}};
  }});
  const realm = createRealm({extensions: [extension]});
  try {
    expect(await realm.evaluate('const result=await read(object);return [result===object,result.value];'))
      .toMatchObject({ok: true, returnValue: [true, 42]});
    await expect(dump(realm)).rejects.toThrow("recovery for retained host objects");
  } finally {await realm.close();}
});

it("reconnects completed host-local state without repeating its operation", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({bindings: {
    remember: declareHostOperation(() => 3, "re-issue", {onReplay() {}}),
    wait: declareHostOperation(() => {entered(); return new Promise<void>(() => {});}, "re-issue"),
    read: () => 3
  }});
  const execution = original.evaluate('remember();await wait();let answer=read();').catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  let state = 0;
  const remember = vi.fn(() => {throw new Error("Must not repeat completed operation");});
  const reconnect = vi.fn(() => {state = 3;});
  const restored = createRealm({snapshot, bindings: {
    remember: declareHostOperation(remember, "re-issue", {onReplay: reconnect}),
    wait: declareHostOperation(() => Promise.resolve(), "re-issue"), read: () => state
  }});
  try {
    expect(await restored.evaluate('return answer;')).toMatchObject({ok: true, returnValue: 3});
    expect(remember).not.toHaveBeenCalled(); expect(reconnect).toHaveBeenCalledOnce();
  } finally {await restored.close();}
});

it("rejects a restored host operation whose recovery declaration was removed", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({bindings: {read: declareHostOperation(() => {
    entered(); return new Promise<number>(() => {});
  }, "read-side-effect")}});
  const execution = original.evaluate('try{await read()}catch{globalThis.caught=true}').catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const read = vi.fn(() => 7);
  const restored = createRealm({snapshot, bindings: {read}});
  try {await expect(restored.evaluate('return true;')).rejects.toThrow(/declaration|journal record/);}
  finally {await restored.close();}
  expect(read).not.toHaveBeenCalled();
});

it("does not advertise recovery for a pending operation after its realm callback is released", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const realm = createRealm({bindings: {read: declareHostOperation(async (callback: () => Promise<unknown>) => {
    await callback(); realm.releaseCallback(callback); entered();
    return new Promise(() => {});
  }, "re-issue")}});
  const execution = realm.evaluate('let count=0;await read(()=>++count);').catch(error => error);
  try {
    await ready; await realm.pause();
    await expect(dump(realm)).rejects.toThrow(/unrepresented promise continuation/);
  } finally {await realm.close(); await execution;}
});

it("preserves function property objects and their intrinsic prototypes on restore", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const read = Object.assign(declareHostOperation(() => {
    entered(); return new Promise<number>(() => {});
  }, "re-issue"), {metadata: {value: 1}});
  const original = createRealm({bindings: {read}});
  const execution = original.evaluate('read.metadata={value:42};await read();let answer=[read.metadata.value,Object.getPrototypeOf(read.metadata)===Object.prototype];').catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, bindings: {read: Object.assign(declareHostOperation(() => Promise.resolve(7), "re-issue"), {metadata: {value: 0}})}});
  try {expect(await restored.evaluate('return answer;')).toMatchObject({ok: true, returnValue: [42, true]});}
  finally {await restored.close();}
});


it("uses a registered module recovery policy in a realm", async () => {
  registerPendingHostCallPolicy({moduleId: "realm-registered", operation: "read", policy: "re-issue"});
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({modules: {"realm-registered": {read: () => {entered(); return new Promise<number>(() => {});}}}});
  const execution = original.evaluate('import {read} from "realm-registered";let answer=await read();').catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, modules: {"realm-registered": {read: () => Promise.resolve(23)}}});
  try {expect(await restored.evaluate('return answer;')).toMatchObject({ok: true, returnValue: 23});}
  finally {await restored.close();}
});


it("recaptures the same pending host invocation and releases its accounting on close", async () => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const log = vi.fn();
  const calls = vi.fn();
  const waiting = declareHostOperation(() => {calls(); entered(); return new Promise<number>(() => {});}, "re-issue");
  let realm = createRealm({bindings: {read: waiting}, sink: {log, error: vi.fn()}});
  let execution = realm.evaluate('console.log("once");let answer=await read();').catch(error => error);
  let snapshot;
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      await ready; await realm.pause(); snapshot = JSON.parse(await dump(realm));
      await realm.close(); await execution;
      if (cycle < 2) {
        ready = new Promise<void>(resolve => {entered = resolve;});
        realm = createRealm({snapshot, bindings: {read: waiting}, sink: {log, error: vi.fn()}});
        execution = realm.evaluate('return 0;').catch(error => error);
      }
    }
  } finally {await realm.close(); await execution;}
  const budget = new Budget();
  const restored = createRealm({snapshot, budget, bindings: {read: declareHostOperation(() => Promise.resolve(29), "re-issue")}});
  try {expect(await restored.evaluate('return answer;')).toMatchObject({ok: true, returnValue: 29});}
  finally {await restored.close();}
  expect(log).toHaveBeenCalledOnce(); expect(calls).toHaveBeenCalledTimes(3);
  expect(budget.currentDataSize).toBe(0); expect([...budget.retainedValues()]).toEqual([]);
});
