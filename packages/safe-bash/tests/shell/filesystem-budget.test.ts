import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CommandRegistry, type FuseFileSystem, type FuseFileHandle, type ByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";
import { cloudflareWorkerLimits } from "../../src/shell/worker-limits.js";
import {scopeFuseFileSystem, readFuseFileStream} from "@poe-code/safe-fs";

const encoder = new TextEncoder();
const operationLimit = (error: unknown): boolean => error instanceof ShellLimitError && error.limit === "maxFileSystemOperations";

test("completed executions do not retain budgets on the shared memory filesystem", async context => {
  const { shell, fs } = fixture(context, 10);
  await shell.exec("probe");
  assert.equal(Object.hasOwn(fs, "_activeRuntimeBudget"), false);
});

test("native filesystem charges remain owned by overlapping executions", async context => {
  const {getpath:ignoredGetpath,...fs} = createMemoryFuseFileSystem();
  const entered = deferred<void>();
  const resume = deferred<void>();
  const commands = new CommandRegistry([{ name: "charge", async execute(context) {
    entered.resolve();
    await resume.promise;
    await context.fs.getattr(context.fs.root);
    return { exitCode: 0 };
  } }]);
  const first = new Shell({ fs, deviceView: "provided", commands, limits: { maxFileSystemOperations: 0 } });
  const second = new Shell({ fs, deviceView: "provided", limits: { maxFileSystemOperations: 10 } });
  context.after(async () => { await first.dispose(); await second.dispose(); });
  const result = first.exec("charge");
  const rejected = assert.rejects(result, operationLimit);
  await entered.promise;
  await second.exec(":");
  resume.resolve();
  await rejected;
});

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(context: TestContext, maximum: number, filesystem: FuseFileSystem = createMemoryFuseFileSystem()) {
  // Isolate command admissions from optional cwd path refresh operations.
  const native=filesystem;
  Reflect.deleteProperty(native,"getpath");
  const commands = new CommandRegistry([
    { name: "probe", async execute({ fs, signal }) { await fs.getattr(fs.root, undefined, { signal }); return { exitCode: 0 }; } },
    { name: "invoke", async execute(context) { return context.invoke!("probe", []); } },
  ]);
  const shell = new Shell({ fs: native, deviceView: "provided", commands, limits: { maxFileSystemOperations: maximum } });
  context.after(() => shell.dispose());
  return { shell, commands, fs: native };
}

function observeAdmissions(context: TestContext) {
  const events: string[] = [];
  const operation = Budget.prototype.fileSystemOperation;
  const observed = new WeakSet<AbortSignal>();
  context.mock.method(Budget.prototype, "fileSystemOperation", function(this: Budget) {
    if (!observed.has(this.signal)) {
      observed.add(this.signal);
      this.signal.addEventListener("abort", () => { events.push("root-abort"); }, { once: true });
    }
    events.push("admission-attempt");
    try { Reflect.apply(operation, this, []); events.push("admitted"); }
    catch (error) { events.push("admission-rejected"); throw error; }
  });
  return events;
}

test("filesystem operation profiles and nonnegative safe-integer validation", () => {
  assert.equal(Reflect.get(resolveLimits(), "maxFileSystemOperations"), Infinity);
  assert.equal(Reflect.get(cloudflareWorkerLimits, "maxFileSystemOperations"), 10_000);
  for (const value of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => resolveLimits({ maxFileSystemOperations: value }), RangeError);
  }
  assert.equal(resolveLimits({ maxFileSystemOperations: Infinity }).maxFileSystemOperations, Infinity);
  assert.equal(Reflect.get(resolveLimits({ maxFileSystemOperations: 0 }), "maxFileSystemOperations"), 0);
});

test("zero rejects metadata before dispatch but permits filesystem-free commands", async context => {
  const { shell, fs } = fixture(context, 0);
  const stat = context.mock.method(fs, "getattr");
  assert.equal((await shell.exec(":")).exitCode, 0);
  await assert.rejects(shell.exec("probe"), operationLimit);
  assert.equal(stat.mock.callCount(), 0);
});

for (const source of [
  "probe; probe", "probe; : $(probe)", "probe; (probe)",
  "probe; invoke", "probe; eval probe", "function nested { probe; }; probe; nested",
]) {
  test(`filesystem operations share admission across ${source}`, async context => {
    const events = observeAdmissions(context);
    const { shell, fs } = fixture(context, 1);
    const original = fs.getattr;
    const stat = context.mock.method(fs, "getattr", function(this: FuseFileSystem, ...args: Parameters<FuseFileSystem["getattr"]>) {
      events.push("backend-stat");
      return Reflect.apply(original, this, args);
    });
    await assert.rejects(shell.exec(source), operationLimit);
    context.diagnostic(JSON.stringify({ source, events }));
    assert.equal(stat.mock.callCount(), 1);
    assert.deepEqual(events, ["admission-attempt", "admitted", "backend-stat", "admission-attempt", "root-abort", "admission-rejected"]);
  });
}

test("filesystem operations share admission across probe | probe after backend entry", async context => {
  const events = observeAdmissions(context);
  const { shell, commands, fs } = fixture(context, 1);
  const entered = deferred<void>();
  let probes = 0;
  commands.register({ name: "probe", async execute({ fs, signal }) {
    if (probes++ > 0) await entered.promise;
    await fs.getattr(fs.root, undefined, { signal });
    return { exitCode: 0 };
  } }, { replace: true });
  const original = fs.getattr;
  const stat = context.mock.method(fs, "getattr", function(this: FuseFileSystem, ...args: Parameters<FuseFileSystem["getattr"]>) {
    events.push("backend-stat");
    entered.resolve();
    return Reflect.apply(original, this, args);
  });
  try {
    await assert.rejects(shell.exec("probe | probe"), operationLimit);
    assert.equal(probes, 2);
    assert.equal(stat.mock.callCount(), 1);
    assert.deepEqual(events, ["admission-attempt", "admitted", "backend-stat", "admission-attempt", "root-abort", "admission-rejected"]);
  } finally {
    entered.resolve();
    context.diagnostic(JSON.stringify({ events }));
  }
});

for (const reason of [null, false, 0, "", NaN]) {
  test(`pipeline root cancellation before backend entry prevents dispatch: ${String(reason)}`, async context => {
    const events = observeAdmissions(context);
    const { shell, commands, fs } = fixture(context, 1);
    const controller = new AbortController();
    const lookedUp = deferred<void>();
    const bothStarted = deferred<void>();
    const original = fs.getattr;
    let probes = 0;
    let calls = 0;
    Object.defineProperty(fs, "getattr", { configurable: true, get() {
      if (events.includes("admitted") && !controller.signal.aborted) {
        events.push("backend-stat-lookup");
        controller.abort(reason);
        lookedUp.resolve();
      }
      return function(this: FuseFileSystem, ...args: Parameters<FuseFileSystem["getattr"]>) {
        calls++;
        events.push("backend-stat");
        return Reflect.apply(original, this, args);
      };
    } });
    commands.register({ name: "probe", async execute({ fs, signal }) {
      if (probes++ > 0) {bothStarted.resolve(); await lookedUp.promise;}
      else await bothStarted.promise;
      await fs.getattr(fs.root, undefined, { signal });
      return { exitCode: 0 };
    } }, { replace: true });
    try {
      await assert.rejects(shell.exec("probe | probe", { signal: controller.signal }), error => Object.is(error, reason));
      assert.equal(calls, 0);
      assert.equal(probes, 2);
      assert.deepEqual(events, ["admission-attempt", "admitted", "backend-stat-lookup", "root-abort"]);
    } finally {
      lookedUp.resolve();
      context.diagnostic(JSON.stringify({ events }));
    }
  });
}

test("source and nested sh share the same operation counter", async context => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/script", encoder.encode("probe; probe"));
  const {shell} = fixture(context, 100, memory);
  for(const source of ["source /script", "sh /script"]) {
    assert.equal((await shell.exec(source)).exitCode, 0);
    await assert.rejects(shell.exec(source, {limits:{maxFileSystemOperations:1}}), operationLimit);
  }
});

test("each exec resets admission without resetting borrowed filesystem contents", async context => {
  const memory = createMemoryFuseFileSystem();
  const {shell,commands}=fixture(context,100,memory);
  commands.register({name:"persist",async execute({fs}){await writeFuseFile(fs,"/saved",encoder.encode("x"),{flag:"a"});return {exitCode:0};}});
  assert.equal((await shell.exec("persist")).exitCode,0);
  assert.equal((await shell.exec("persist")).exitCode,0);
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/saved")),"xx");
  const replacement=createMemoryFuseFileSystem();
  assert.equal((await shell.exec("persist",{fs:replacement})).exitCode,0);
  assert.equal(new TextDecoder().decode(await readFuseFile(replacement, "/saved")),"x");
});

test("provider internal calls do not consume separate admissions", async context => {
  const core=createMemoryFuseFileSystem();
  const filesystem={...core, async getattr(...args:Parameters<typeof core.getattr>){assert.equal(this,filesystem);return core.getattr(...args);}};
  const {shell}=fixture(context,1,filesystem);
  assert.equal((await shell.exec("probe")).exitCode,0);
});

test("failed operations consume admission even when the command catches their errors", async context => {
  const { shell, commands, fs } = fixture(context, 1);
  const reason = false;
  const stat = context.mock.method(fs, "getattr", async () => { throw reason; });
  commands.register({ name: "caught", async execute({ fs }) {
    await assert.rejects(fs.getattr(fs.root), error => error === reason);
    await fs.getattr(fs.root);
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("caught"), operationLimit);
  assert.equal(stat.mock.callCount(), 1);
});

test("exhausted admission cannot be swallowed to resume filesystem work", async context => {
  const { shell, commands, fs } = fixture(context, 0);
  const stat = context.mock.method(fs, "getattr");
  commands.register({ name: "catchall", async execute({ fs }) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await fs.getattr(fs.root); } catch { }
    }
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("catchall"), operationLimit);
  assert.equal(stat.mock.callCount(), 0);
});

test("native reads meter each operation and release handles after exhaustion", async context => {
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, "/input", encoder.encode("abc"));
  const core=memory, entry=await core.lookup(core.root,encoder.encode("input"));
  context.after(()=>core.forget(entry.ino,1));
  let closes=0;
  const filesystem={...core,async release(...args:Parameters<typeof core.release>){closes++;await core.release(...args);}};
  const {shell,commands}=fixture(context,4,filesystem);
  commands.register({name:"handle",async execute({fs,registerCleanup}){
    const admitted=await fs.lookup(fs.root,encoder.encode("input"));
    const fh=await fs.open(admitted.ino,{access:"read"});registerCleanup!(()=>fs.release(admitted.ino,fh));
    await fs.getattr(admitted.ino,fh);
    assert.deepEqual(await fs.read(admitted.ino,fh,0n,1),encoder.encode("a"));
    await fs.read(admitted.ino,fh,1n,1);return {exitCode:0};
  }});
  await assert.rejects(shell.exec("handle"),operationLimit);assert.equal(closes,1);
});

for (const reason of [null, false, 0, "", NaN]) {
  test(`caller cancellation preserves ${String(reason)} before filesystem admission`, async context => {
    const controller = new AbortController();
    const { shell, commands, fs } = fixture(context, 0);
    const stat = context.mock.method(fs, "getattr");
    commands.register({ name: "cancel", async execute({ fs }) {
      controller.abort(reason);
      await fs.getattr(fs.root);
      return { exitCode: 0 };
    } });
    await assert.rejects(shell.exec("cancel", { signal: controller.signal }), error => Object.is(error, reason));
    assert.equal(stat.mock.callCount(), 0);
  });
}

for (const reason of [null, false, 0, "", NaN]) {
  test(`operation-local falsey cancellation neither dispatches nor spends admission: ${String(reason)}`, async context => {
    const { shell, commands, fs } = fixture(context, 1);
    const stat = context.mock.method(fs, "getattr");
    const controller = new AbortController();
    controller.abort(reason);
    commands.register({ name: "cancelop", async execute({ fs }) {
      await assert.rejects(fs.getattr(fs.root, undefined, { signal: controller.signal }), error => Object.is(error, reason));
      await fs.getattr(fs.root);
      return { exitCode: 0 };
    } });
    assert.equal((await shell.exec("cancelop")).exitCode, 0);
    assert.equal(stat.mock.callCount(), 1);
  });
}

test("concurrent executions on one borrowed filesystem have independent operation counters", async context => {
  const { shell, commands, fs } = fixture(context, 1);
  const release = deferred<void>();
  const entered = deferred<void>();
  let admissions = 0;
  commands.register({ name: "parallel", async execute({ fs }) {
    if (++admissions === 2) entered.resolve();
    await release.promise;
    await fs.getattr(fs.root);
    return { exitCode: 0 };
  } });
  const stat = context.mock.method(fs, "getattr");
  const execution = Promise.all([shell.exec("parallel"), shell.exec("parallel")]);
  try { await Promise.race([entered.promise, execution]); }
  finally { release.resolve(); }
  assert.deepEqual((await execution).map(result => result.exitCode), [0, 0]);
  assert.equal(stat.mock.callCount(), 2);
});

test("denied publication never acquires its input iterator", async context => {
  const { shell, commands } = fixture(context, 0);
  let acquired = 0;
  commands.register({ name: "upload", async execute({ fs }) {
    await fs.publish!(fs.root, encoder.encode("data"), { async *[Symbol.asyncIterator]() { acquired++; yield encoder.encode("x"); } }, {expected:null});
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("upload"), operationLimit);
  assert.equal(acquired, 0);
});

for (const reason of [null, false, 0, "", NaN]) {
  test(`budget failure remains primary while falsey handle cleanup drains: ${String(reason)}`, async context => {
    const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, "/data", encoder.encode("x"));
    const core=memory,entry=await core.lookup(core.root,encoder.encode("data"));
    context.after(()=>core.forget(entry.ino,1));let closes=0;
    const filesystem={...core,async release(...args:Parameters<typeof core.release>){closes++;await core.release(...args);throw reason;}};
    const {shell,commands}=fixture(context,2,filesystem);
    commands.register({name:"exhaust",async execute({fs,registerCleanup}){
      const admitted=await fs.lookup(fs.root,encoder.encode("data"));
    const fh=await fs.open(admitted.ino,{access:"read"});registerCleanup!(()=>fs.release(admitted.ino,fh));
      await fs.read(admitted.ino,fh,0n,1);return {exitCode:0};
    }});
    await assert.rejects(shell.exec("exhaust"),operationLimit);assert.equal(closes,1);
  });
}

for (const source of ["test -e /", "cd /", "printf x > /out", "echo /*"]) {
  test(`actual builtin filesystem work observes zero admission: ${source}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const core=fs;
    const { shell } = fixture(context, 0, core);
    const methods = ["getattr", "access", "lookup", "opendir", "create", "write"] as const;
    const spies = methods.map(name => context.mock.method(core, name, {}));
    await assert.rejects(shell.exec(source), operationLimit);
    for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
  });
}

test("frozen native hosts preserve method receivers and absent optional methods", async () => {
  const core=createMemoryFuseFileSystem();
  const {publish:ignoredPublish,...rest}=core;
  const host=Object.freeze({...rest,async getattr(...args:Parameters<typeof core.getattr>){assert.equal(this,host);return core.getattr(...args);}});
  let operations=0;
  const fs=scopeFuseFileSystem(host,()=>{operations++;},new AbortController().signal);
  try{assert.equal(fs.publish,undefined);await fs.getattr(fs.root);assert.equal(operations,1);}
  finally{await fs.destroy();}
});

test("native optional operations charge before backend dispatch", async () => {
  const core=createMemoryFuseFileSystem(), reason=new ShellLimitError("maxFileSystemOperations");
  let calls=0;
  const fs=scopeFuseFileSystem({...core,async publish(){calls++;throw new Error("dispatched");}},()=>{throw reason;},new AbortController().signal);
  try{await assert.rejects(fs.publish!(fs.root,encoder.encode("new"),{[Symbol.asyncIterator](){throw new Error("consumed");}},{expected:null}),error=>error===reason);assert.equal(calls,0);}
  finally{await fs.destroy();}
});

test("closed invocation does not leave an admitted filesystem view usable", async context => {
  const { shell, commands, fs } = fixture(context, 10);
  const stat = context.mock.method(fs, "getattr");
  let retained: FuseFileSystem | undefined;
  commands.register({ name: "retain", execute({ fs }) { retained = fs; return { exitCode: 0 }; } });
  assert.equal((await shell.exec("retain")).exitCode, 0);
  await assert.rejects(retained!.getattr(retained!.root));
  assert.equal(stat.mock.callCount(), 0);
});

test("later invocations cannot reopen a retained memory filesystem scope", async context => {
  const { shell, commands, fs } = fixture(context, 1);
  const stat = context.mock.method(fs, "getattr");
  let retained: FuseFileSystem | undefined;
  commands.register({ name: "retain", execute({ fs }) { retained = fs; return { exitCode: 0 }; } });
  commands.register({ name: "later", async execute({ fs }) {
    await assert.rejects(retained!.getattr(retained!.root));
    await fs.getattr(fs.root);
    return { exitCode: 0 };
  } });
  assert.equal((await shell.exec("retain")).exitCode, 0);
  const result = await shell.exec("later");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(stat.mock.callCount(), 1);
});

test("overlapping memory filesystem invocations keep their own operation budgets", async context => {
  const first = fixture(context, 1);
  const second = fixture(context, 1, first.fs);
  const firstEntered = deferred<void>();
  const secondEntered = deferred<void>();
  const releaseFirst = deferred<void>();
  const releaseSecond = deferred<void>();
  first.commands.register({ name: "first", async execute({ fs }) {
    await fs.getattr(fs.root);
    firstEntered.resolve();
    await releaseFirst.promise;
    await fs.getattr(fs.root);
    return { exitCode: 0 };
  } });
  second.commands.register({ name: "second", async execute({ fs }) {
    secondEntered.resolve();
    await releaseSecond.promise;
    await fs.getattr(fs.root);
    return { exitCode: 0 };
  } });
  const firstResult = first.shell.exec("first").then(value => ({ value }), error => ({ error }));
  let secondResult: typeof firstResult | undefined;
  try {
    await firstEntered.promise;
    secondResult = second.shell.exec("second").then(value => ({ value }), error => ({ error }));
    await secondEntered.promise;
    releaseFirst.resolve();
    const firstOutcome = await firstResult;
    releaseSecond.resolve();
    const secondOutcome = await secondResult;
    assert.ok("error" in firstOutcome && operationLimit(firstOutcome.error));
    assert.ok("value" in secondOutcome, "another invocation exhausted the second budget");
    assert.equal(secondOutcome.value.exitCode, 0, secondOutcome.value.stderr);
    assert.equal(secondOutcome.value.stderr, "");
  } finally {
    releaseFirst.resolve();
    releaseSecond.resolve();
    await Promise.all([firstResult, secondResult]);
  }
});

test("an unstarted read stream cannot acquire after its Shell invocation closes", async context => {
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, "/data", Uint8Array.of(7));
  const {shell,commands}=fixture(context,1,memory);
  let retained:ByteSource|undefined;
  commands.register({name:"retainstream",execute({fs}){retained=readFuseFileStream(fs,"/data");return {exitCode:0};}});
  assert.equal((await shell.exec("retainstream")).exitCode,0);
  await assert.rejects(retained![Symbol.asyncIterator]().next());
});

test("budget failure drains a late native handle and gated release before settling", async context => {
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, "/data", encoder.encode("x"));
  const core=memory,entry=await core.lookup(core.root,encoder.encode("data"));
  context.after(()=>core.forget(entry.ino,1));
  const entered=deferred<void>(),acquisition=deferred<FuseFileHandle>(),closing=deferred<void>(),release=deferred<void>();
  const filesystem={...core,open(){entered.resolve();return acquisition.promise;},async release(...args:Parameters<typeof core.release>){closing.resolve();await release.promise;await core.release(...args);}};
  const {shell,commands}=fixture(context,2,filesystem);
  commands.register({name:"late",async execute({fs,registerCleanup}){
    const admitted=await fs.lookup(fs.root,encoder.encode("data"));
    const pending=fs.open(admitted.ino,{access:"read"});
    registerCleanup!(async()=>{await fs.release(admitted.ino,await pending);});
    await entered.promise;await fs.getattr(fs.root);return {exitCode:0};
  }});
  let settled=false;const outcome=assert.rejects(shell.exec("late"),operationLimit).finally(()=>{settled=true;});
  const fh=await core.open(entry.ino,{access:"read"});
  try{await entered.promise;await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(settled,false);acquisition.resolve(fh);await closing.promise;assert.equal(settled,false);}
  finally{acquisition.resolve(fh);release.resolve();await outcome;}
});

for(const reason of [null,false,0,"",NaN])test(`close-only failure remains exact after native handle capacity is exhausted: ${String(reason)}`,async context=>{
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, "/data", encoder.encode("x"));
  const core=memory,entry=await core.lookup(core.root,encoder.encode("data"));context.after(()=>core.forget(entry.ino,1));let closes=0;
  const filesystem={...core,async release(...args:Parameters<typeof core.release>){closes++;await core.release(...args);throw reason;}};
  const {shell,commands}=fixture(context,2,filesystem);
  commands.register({name:"closefail",async execute({fs,registerCleanup}){const admitted=await fs.lookup(fs.root,encoder.encode("data"));
    const fh=await fs.open(admitted.ino,{access:"read"});registerCleanup!(()=>fs.release(admitted.ino,fh));return {exitCode:0};}});
  await assert.rejects(shell.exec("closefail"),error=>Object.is(error,reason));assert.equal(closes,1);
});

test("Worker profile bounds guest pathname components before default device filesystem resolution (#606)", async context => {
  const fs = createMemoryFuseFileSystem();
  const lookup = context.mock.method(fs, "lookup");
  const { createStandardCommands } = await import("../../src/commands/index.js");
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(createStandardCommands()), limits: cloudflareWorkerLimits });
  context.after(() => shell.dispose());
  const start = Date.now();
  const result = await shell.exec('x=a/; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do x="$x$x"; done; cat "/$x"');
  const elapsed = Date.now() - start;
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /name too long/i);
  assert.equal(lookup.mock.callCount(), 0);
  assert.ok(elapsed < 500, `Expected fast rejection before path resolution, took ${elapsed}ms`);
});
