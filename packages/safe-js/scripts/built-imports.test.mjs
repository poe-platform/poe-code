import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

// Native build probes include process startup and cold module loading. Keep
// those external checks bounded without treating shared-host startup latency
// as an interpreter failure; unit tests retain their short deadlines.
const nativeProbeTimeoutMs = 120_000;
for (const count of [512, 513]) {
  test(`built closure-property accounting handles ${count} nodes on a cold stack`, () => {
    const entry = name => JSON.stringify(new URL(`../dist/${name}.js`, import.meta.url).href);
    const source = `
      import assert from "node:assert/strict";
      import { createSandboxClosure, measureSandboxData } from ${entry("interp/values")};
      const count = ${count};
      let root;
      for (let index = 0; index < count; index++)
        root = createSandboxClosure({ call: () => undefined, properties: { next: root } });
      assert.equal(measureSandboxData([root]), count * 7);
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8", timeout: nativeProbeTimeoutMs });
    assert.equal(result.status, 0, result.stderr || String(result.error));
  });
}

test("Workerd public entry bundles without native filesystem authority", async () => {
  const result = await build({
    entryPoints: ["workerd", "core", "modules/fs"].map(name => new URL(`../dist/${name}.js`, import.meta.url).pathname),
    bundle: true, platform: "neutral", format: "esm", conditions: ["workerd"],
    outdir: "/memory/safe-js-portable", loader: {".wasm": "copy"}, write: false, metafile: true
  });
  assert.ok(result.outputFiles.length > 0);
  assert.equal(Object.keys(result.metafile.inputs).some(name => name.includes("native-seek")), false);
});

for (const condition of ["workerd", "worker", "browser"]) {
test(`portable SDK executes without Node globals or shared memory under ${condition}`, async () => {
  const directory = new URL("../dist/", import.meta.url).pathname;
  const result = await build({
    stdin: { contents: `import { run, makeFsModule, makeEnvModule, makeLogModule, dump, restore, parse, parseModule, parseSourceModule, deepCopyFromSandbox, deepCopyToSandbox, SandboxError, SnapshotValidationError, declareHostOperation } from "@poe-code/safe-js";
      import { Budget, createRealm, createRootedSourceResolver } from "./core.js";
      import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
      import { writeFuseFile, mkdirFusePath } from "@poe-platform/safe-fs/runtime-core";
      export { Budget, run, makeFsModule, makeEnvModule, makeLogModule, createRealm, createRootedSourceResolver, createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, dump, restore, parse, parseModule, parseSourceModule, deepCopyFromSandbox, deepCopyToSandbox, SandboxError, SnapshotValidationError, declareHostOperation };`, resolveDir: directory },
    bundle: true, platform: "neutral", format: "esm", conditions: [condition], write: false,
    outdir: "/memory/safe-js", loader: {".wasm": "copy"}
  });
  const entry = result.outputFiles.find(file => file.path.endsWith("/stdin.js"));
  const url = "data:text/javascript;base64," + Buffer.from(entry.text).toString("base64");
  // Node 18 does not expose Web Crypto by default. Supply the browser/Worker
  // capability before removing Node globals from this portable execution realm.
  const initialize = condition === "workerd"
    ? 'import * as sdk from "./stdin.js"; export default { async fetch() {'
    : `globalThis.crypto ??= (await import("node:crypto")).webcrypto;
    globalThis.process = undefined; globalThis.Buffer = undefined;
    globalThis.SharedArrayBuffer = undefined;`;
  const script = `${initialize}
    const { Budget, run, createRealm, createRootedSourceResolver, makeFsModule, makeEnvModule, makeLogModule, createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, dump, restore, parse, parseModule, parseSourceModule, deepCopyFromSandbox, deepCopyToSandbox, SandboxError, SnapshotValidationError, declareHostOperation } = ${condition === "workerd" ? "sdk" : `await import(${JSON.stringify(url)})`};
    if ([dump, restore, parse, parseModule, parseSourceModule, deepCopyFromSandbox, deepCopyToSandbox, SandboxError, SnapshotValidationError, declareHostOperation].some(value => typeof value !== "function")) throw new Error("Missing portable API");
    const source = 'return "x".repeat(1100000);';
    const execution = run(source);
    await execution;
    const restored = restore(JSON.parse(await dump(execution)), { source });
    if (restored.sourceHash === undefined) throw new Error("Portable snapshot restore failed");
    const ownerBudget = new Budget();
    const foreign = (await run("return eval", {budget:ownerBudget})).returnValue;
    const getLong = (await run('const s="x".repeat(100);return ()=>s')).returnValue;
    const budgetFailures = [];
    for (const [source, limits, expected] of [
      ['return foreign("for(let i=0;i<1000;i++);42")', {maxSteps: 100}, "steps"],
      ['return await foreign("(async()=>{await 0;for(let i=0;i<1000;i++);return 42})()")', {maxSteps: 100}, "steps"],
      ['return foreign("(function(){for(let i=0;i<1000;i++);return 42}).bind(null)()")', {maxSteps: 100}, "steps"],
      ['return new (foreign("Promise"))(foreign("resolve=>{for(let i=0;i<1000;i++);resolve(42)}"))', {maxSteps: 100}, "steps"],
      ['return foreign("new(class{value=(()=>{for(let i=0;i<1000;i++);return 42})()})")', {maxSteps: 100}, "steps"],
      ['return foreign("Array").from({length:50}).length', {arrayLength: 25}, "arrayLength"],
      ['return new (foreign("Uint8Array"))({length:50}).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Array.from")({length:50}).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Function.prototype.apply").call(()=>1,null,{length:50})', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Number.prototype.toFixed").call(1,{valueOf(){return 100}}).length', {stringLength: 100}, "stringLength"],
      ['return foreign("String.prototype.repeat").call("xx",{valueOf(){return 100}}).length', {stringLength: 100}, "stringLength"],
      ['const rx={flags:"g",lastIndex:0,constructor:{[Symbol.species]:function(){this.exec=()=>({0:{toString:getLong}})}}};return foreign("RegExp.prototype[Symbol.matchAll]").call(rx,"a").next().done', {stringLength: 80}, "stringLength"],
      ['return foreign("Array").from({*[Symbol.iterator](){for(let i=0;i<50;i++)yield i}}).length', {arrayLength: 25}, "arrayLength"],
      ['return new (foreign("ArrayBuffer"))(50).byteLength', {arrayLength: 25}, "arrayLength"],
      ['return foreign("new TextEncoder()").encode("x".repeat(50)).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Array.prototype.map").call({length:50,0:1},x=>x).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Array.prototype.join").call(Array(20).fill("xxxxxxxxxx"),",").length', {stringLength: 100}, "stringLength"],
      ['try{await foreign("Promise").any({*[Symbol.iterator](){for(let i=0;i<50;i++)yield Promise.reject(i)}})}catch(e){return e.errors.length}', {arrayLength: 25}, "arrayLength"],
      ['return new (foreign("AggregateError"))({*[Symbol.iterator](){for(let i=0;i<50;i++)yield i}},"m").errors.length', {arrayLength: 25}, "arrayLength"],
      ['const o={};for(let i=0;i<50;i++)o[i]=i;return foreign("Object.entries")(o).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("/a/g")[Symbol.split]("a".repeat(50)).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Uint8Array").from({*[Symbol.iterator](){for(let i=0;i<50;i++)yield i}}).length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("Uint8Array.prototype.join").call(new Uint8Array(20),"xxxxxxxxxx").length', {stringLength: 100}, "stringLength"],
      ['return foreign("Object.groupBy")({*[Symbol.iterator](){for(let i=0;i<50;i++)yield i}},()=>"a").a.length', {arrayLength: 25}, "arrayLength"],
      ['return foreign("JSON.stringify")(Array(50).fill("xxxx")).length', {stringLength: 100}, "stringLength"],
      ['return foreign("Iterator.from")({*[Symbol.iterator](){for(let i=0;i<50;i++)yield i}}).toArray().length', {arrayLength: 25}, "arrayLength"],
      ['function* outer(){for(let i=0;i<30;i++)yield(function*(){yield i})()}return foreign("Iterator.zip")(outer()).next().value.length', {arrayLength: 25}, "arrayLength"],
      ['const inputs={};for(let i=0;i<30;i++)inputs[i]=(function*(){yield i})();return foreign("Iterator.zipKeyed")(inputs).next().value[0]', {maxSteps: 100}, "steps"],
      ['return foreign("Set.prototype.union").call(new Set([1,2]),{size:50,has:()=>false,keys:function*(){for(let i=0;i<50;i++)yield i}}).size', {maxSteps: 100}, "steps"],
      ['class Sub extends foreign("Array"){};return new Sub(50).length', {arrayLength: 25}, "arrayLength"]
    ]) {
      const ownerSteps = ownerBudget.stepsUsed;
      let failure;
      try { await run(source, {bindings: {foreign,getLong}, budget: new Budget(limits)}); }
      catch (error) { failure = error; }
      if (failure?.budget !== expected) budgetFailures.push(source);
      if (ownerBudget.stepsUsed !== ownerSteps) budgetFailures.push("Charged the former owner: " + source);
      const beforeSuccess = ownerBudget.stepsUsed;
      const success = await run(source, {bindings: {foreign,getLong}});
      if (!success.ok || ownerBudget.stepsUsed !== beforeSuccess)
        budgetFailures.push("Successful operation changed owner accounting: " + source);
    }
    for (const source of [
      'const Locale=foreign("Intl.Locale");return new Locale("en-US").maximize().minimize().toString()',
      'return new (foreign("Number"))({valueOf(){return 7}}).valueOf()',
      'return new (foreign("String"))({toString(){return "text"}}).valueOf()',
      'return new (foreign("Boolean"))(true).valueOf()'
    ]) {
      const steps=ownerBudget.stepsUsed;
      const data=ownerBudget.currentDataSize;
      const result=await run(source,{bindings:{foreign}});
      if(!result.ok || ownerBudget.stepsUsed!==steps || ownerBudget.currentDataSize!==data)
        budgetFailures.push("Constructor helper charged its former owner: "+source);
    }
    const getIso = (await run('const s="2020-01-01T00:00:00.000Z";return ()=>s', {budget:ownerBudget})).returnValue;
    for (const expression of [
      "Temporal.Instant.from",
      "x=>Temporal.Instant.compare(x,x)",
      "x=>new Temporal.Instant(0n).equals(x)",
      "x=>new Temporal.Instant(0n).until(x)",
      "x=>new Temporal.Instant(0n).since(x)"
    ]) {
      const convert = (await run('return evaluate(expression)', {bindings:{evaluate:foreign,expression}})).returnValue;
      const source = 'return convert({toString:getIso})';
      const ownerSteps = ownerBudget.stepsUsed;
      let failure;
      try { await run(source, {bindings:{convert,getIso}, budget:new Budget({stringLength:20})}); }
      catch (error) { failure = error; }
      if(failure?.budget !== "stringLength") budgetFailures.push("Instant conversion missed the caller limit: " + expression);
      const success = await run(source, {bindings:{convert,getIso}});
      if(!success.ok || ownerBudget.stepsUsed !== ownerSteps)
        budgetFailures.push("Instant conversion charged its former owner: " + expression);
    }
    if (budgetFailures.length) throw new Error("Foreign execution missed the caller budget: " + budgetFailures.join("; "));
    if (makeEnvModule(["MISSING"]).get("MISSING") !== undefined) throw new Error("Missing env failed");
    if (makeEnvModule({ allow: ["TOKEN"], values: { TOKEN: "explicit" } }).get("TOKEN") !== "explicit") throw new Error("Explicit env failed");
    const lines = [];
    console.log = line => lines.push(JSON.parse(line));
    const log = makeLogModule();
    log.info("portable"); log.error("failure"); log.event("ready", { ok: true });
    if (JSON.stringify(lines.map(line => line.type)) !== '["info","error","event"]') throw new Error("Portable logging failed");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/value", new TextEncoder().encode("portable"));
    const modules = { fs: makeFsModule({ adapter: fs, readFileMaxBytes: Infinity, hostReadMemoryLimit: Infinity }) };
    const result = await run('import {readFile} from "fs"; return await readFile("/value", "utf8");', { modules });
    if (result.returnValue !== "portable") throw new Error("Portable filesystem read failed");
    await mkdirFusePath(fs, "/source");
    await writeFuseFile(fs, "/source/value.ajs", new TextEncoder().encode("export const value = 42;"));
    const resolver = await createRootedSourceResolver("/source", fs);
    try {
      const imported = await run('export {value} from "./value.ajs";', {
        sourceType: "module", filename: await resolver.entryId(), sourceResolver: resolver
      });
      if (imported.returnValue.value !== 42) throw new Error("Portable source import failed");
    } finally { await resolver.dispose(); }
    const realm = createRealm();
    try {
      if ((await realm.evaluate("return await Promise.resolve(42);")).returnValue !== 42) throw new Error("Portable realm failed");
    } finally { await realm.close(); }
    ${condition === "workerd" ? 'return new Response("ok"); }};' : ""}
  `;
  if (condition === "workerd") {
    const worker = new Miniflare({compatibilityDate: "2026-07-08", cf: false, modulesRoot: "/memory/safe-js",
      rootPath: new URL("../../../out/", import.meta.url).pathname,
      modules: [{type: "ESModule", path: "/memory/safe-js/worker.mjs", contents: script},
        ...result.outputFiles.map(file => file.path.endsWith(".wasm")
          ? {type: "CompiledWasm", path: file.path, contents: file.contents}
          : {type: "ESModule", path: file.path, contents: file.text})]});
    try {
      const response = await worker.dispatchFetch("https://portable.test");
      assert.equal(await response.text(), "ok");
    } finally { await worker.dispose(); }
  } else {
    const execution = spawnSync(process.execPath, ["--input-type=module"], { input: script, encoding: "utf8", timeout: nativeProbeTimeoutMs, maxBuffer: 10 * 1024 * 1024 });
    assert.equal(execution.status, 0, execution.stderr.slice(-4000) || String(execution.error));
  }
});

}

test("portable shared-memory operations retain the caller budget across coercion", async () => {
  const result = await build({
    stdin: {contents: 'export {run, Budget} from "./core.js";', resolveDir: new URL("../dist/", import.meta.url).pathname},
    bundle: true, platform: "neutral", format: "esm", conditions: ["browser"], write: false,
    outdir: "/memory/safe-js", loader: {".wasm": "copy"}
  });
  const entry = result.outputFiles.find(file => file.path.endsWith("/stdin.js"));
  const url = "data:text/javascript;base64," + Buffer.from(entry.text).toString("base64");
  const script = `
    globalThis.crypto ??= (await import("node:crypto")).webcrypto;
    globalThis.process = undefined;
    const {run,Budget} = await import(${JSON.stringify(url)});
    const foreign = (await run("globalThis.buffer=new SharedArrayBuffer(50);return eval")).returnValue;
    for (const source of ['return new (foreign("SharedArrayBuffer"))(50).byteLength', 'return foreign("buffer").slice().byteLength']) {
      let failure;
      try { await run(source,{bindings:{foreign},budget:new Budget({arrayLength:25})}); }
      catch(error) { failure=error; }
      if(failure?.budget!=="arrayLength") throw new Error("Shared-memory caller budget was lost: "+source);
    }
  `;
  const execution = spawnSync(process.execPath, ["--input-type=module"], {input: script, encoding: "utf8", timeout: nativeProbeTimeoutMs, maxBuffer: 10 * 1024 * 1024});
  assert.equal(execution.status, 0, execution.stderr.slice(-4000) || String(execution.error));
});

// Load each complete module graph in a fresh native realm using the same
// external startup budget as the portable subprocess probes.
async function initializeInFreshRealm(source) {
  const worker = new Worker(new URL("data:text/javascript;base64," + Buffer.from(source).toString("base64")), { execArgv: [] });
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Native ESM initialization timed out")), nativeProbeTimeoutMs);
      worker.once("error", reject);
      worker.once("exit", code => {
        if (code === 0) resolve();
        else reject(new Error(`Native ESM initialization exited with code ${code}`));
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("built platform resolution does not add a nested canonical filesystem package scope", () => {
  assert.equal(existsSync(new URL("../dist/package.json", import.meta.url)), false);
});
for (const [name, entry] of Object.entries(manifest.exports)) {
  test(`built ${name} export initializes in a fresh native ESM realm`, async () => {
    const url = new URL(`../${entry.import}`, import.meta.url).href;
    await initializeInFreshRealm(`await import(${JSON.stringify(url)});`);
  });
}

test("built SDK and snapshot helpers initialize together without preloading value modules", async () => {
  const entry = name => JSON.stringify(new URL(`../dist/${name}.js`, import.meta.url).href);
  const source = `
    import { run } from ${entry("index")};
    import { serializeSafeJSSnapshot } from ${entry("snapshot/dump-format")};
    import { restore } from ${entry("restore")};
    if ([run, serializeSafeJSSnapshot, restore].some(value => typeof value !== "function")) throw new Error("Missing exports");
  `;
  await initializeInFreshRealm(source);
});

test("built replay-data helpers initialize without preloading the SDK", async () => {
  const url = new URL("../dist/snapshot/replay-data.js", import.meta.url).href;
  const source = `const {encodeReplayData,decodeReplayData}=await import(${JSON.stringify(url)});
    if(decodeReplayData(encodeReplayData(7))!==7)throw new Error("Replay data round trip failed");`;
  await initializeInFreshRealm(source);
});

test("built data accounting retains optimized code across garbage collections", () => {
  const entry = name => JSON.stringify(new URL(`../dist/interp/${name}.js`, import.meta.url).href);
  const source = `
    import { measureSandboxData, createSandboxClosure } from ${entry("values")};
    import { createIntrinsicArray } from ${entry("object-model")};
    const child = { text: "text" };
    const roots = Array.from({ length: 120 }, (_, index) => index % 3 === 0
      ? createSandboxClosure({ call: () => undefined, retainedValues: () => [child] })
      : index % 3 === 1 ? createIntrinsicArray([child, "text"]) : { child, name: "record" });
    const expected = measureSandboxData(roots);
    for (let pass = 0; pass < 4; pass++) {
      for (let index = 0; index < 100; index++)
        if (measureSandboxData(roots) !== expected) throw new Error("Accounting changed");
      if (pass === 1) console.log("MEASUREMENT_WARMED");
      globalThis.gc();
      await new Promise(resolve => setImmediate(resolve));
    }
  `;
  const result = spawnSync(process.execPath, ["--expose-gc", "--trace-opt", "--no-concurrent-recompilation", "--input-type=module", "-e", source], { encoding: "utf8", timeout: nativeProbeTimeoutMs });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const sections = result.stdout.split("MEASUREMENT_WARMED");
  assert.equal(sections.length, 2, "Missing warmup boundary");
  const optimizations = output => output.split("\n").filter(line =>
    (line.includes("completed optimizing") ||
      (line.includes("completed compiling") && line.includes("target TURBOFAN")) ||
      (line.includes("[optimizing ") && line.includes("(target TURBOFAN)") && line.includes(" - took "))) &&
    line.includes("<JSFunction visit ")).length;
  assert.ok(optimizations(sections[0]) > 0, "Visitor did not optimize during warmup");
  // Compile synchronously so host scheduling cannot move warmup completion
  // past the marker. Recompiling after every collection still fails the check.
  assert.ok(optimizations(sections[1]) <= 1, `Visitor reoptimized ${optimizations(sections[1])} times after warmup`);
});

test("built data accounting releases first-call roots and preserves native observations", () => {
  const url = JSON.stringify(new URL("../dist/interp/values.js", import.meta.url).href);
  const source = `
    import assert from "node:assert/strict";
    import { measureSandboxData } from ${url};
    function measure() {
      const root = { text: "payload" };
      const ticket = {};
      const options = { compileTickets: new Set([ticket]) };
      const values = { root, *[Symbol.iterator]() { yield "abc"; } };
      const iterator = Array.prototype[Symbol.iterator];
      const NativeSet = globalThis.Set;
      let arrays = 0, sets = 0, units;
      Array.prototype[Symbol.iterator] = function () { arrays++; return iterator.call(this); };
      globalThis.Set = class extends NativeSet {
        constructor(iterable) { super(iterable); sets++; }
      };
      try { units = measureSandboxData(values, options); }
      finally { Array.prototype[Symbol.iterator] = iterator; globalThis.Set = NativeSet; }
      assert.equal(units, 3);
      assert.equal(arrays, 0, "Initialization introduced native iterator calls");
      assert.equal(sets, 1, "Initialization introduced native Set calls");
      measureSandboxData([root]);
      return [new WeakRef(root), new WeakRef(ticket), new WeakRef(options)];
    }
    const references = measure();
    for (let index = 0; index < 8; index++) {
      await new Promise(resolve => setImmediate(resolve));
      globalThis.gc();
    }
    for (const reference of references) assert.equal(reference.deref(), undefined);
  `;
  const result = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", source], { encoding: "utf8", timeout: nativeProbeTimeoutMs });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});

test("built scope accounting records retain fast fields without inherited metadata", () => {
  const url = JSON.stringify(new URL("../dist/interp/scope-data-roots.js", import.meta.url).href);
  const source = `
    import assert from "node:assert/strict";
    import { scopeDataRoots } from ${url};
    const child = { text: "old" };
    const cases = [
      { value: child },
      { values: [child] },
      { arguments: { read: () => undefined, capture: () => undefined } },
      { deferred: { chargeIdentity: {}, read: () => undefined, collect: () => {} } }
    ];
    const setPrototypeOf = Object.setPrototypeOf;
    const keys = ["value", "values", "arguments", "deferred"];
    try {
      // Native hooks installed after SDK initialization must never receive a
      // private record, even briefly during construction.
      Object.setPrototypeOf = () => { throw new Error("Private record escaped"); };
      for (const key of keys)
        Object.defineProperty(Object.prototype, key, { __proto__: null, configurable: true, get() { throw new Error("Inherited metadata read"); } });
      for (const data of cases) {
        const root = {};
        scopeDataRoots.set(root, data);
        const record = scopeDataRoots.get(root);
        assert.equal(Object.getPrototypeOf(record), null);
        assert.equal(Object.isFrozen(record), true);
        assert.deepEqual(Reflect.ownKeys(record), Reflect.ownKeys(data));
        assert.ok(%HasFastProperties(record), "Scope accounting record uses dictionary fields");
      }
    } finally {
      Object.setPrototypeOf = setPrototypeOf;
      for (const key of keys) Reflect.deleteProperty(Object.prototype, key);
    }
    assert.equal(Object.isFrozen(child), false);
    child.text = "changed";
    assert.equal(child.text, "changed");
  `;
  const result = spawnSync(process.execPath, ["--allow-natives-syntax", "--input-type=module", "-e", source], { encoding: "utf8", timeout: nativeProbeTimeoutMs });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});

test("built deferred function identities keep fast storage and private construction", () => {
  const entry = name => JSON.stringify(new URL(`../dist/interp/${name}.js`, import.meta.url).href);
  const source = `
    import assert from "node:assert/strict";
    import { DeferredFunction } from ${entry("deferred-function")};
    import { createSandboxClosure, measureSandboxData } from ${entry("values")};
    const setPrototypeOf = Object.setPrototypeOf;
    const payload = { text: "retained" };
    try {
      Object.setPrototypeOf = () => { throw new Error("Private identity escaped"); };
      const pending = new DeferredFunction(
        () => createSandboxClosure({ call: () => undefined, retainedValues: () => [payload] }),
        append => append(payload)
      );
      const root = pending.root;
      assert.equal(Object.getPrototypeOf(root), null);
      assert.equal(Object.isFrozen(root), true);
      assert.deepEqual(Reflect.ownKeys(root), []);
      assert.ok(%HasFastProperties(root), "Deferred identity uses dictionary storage");
      const charge = measureSandboxData([root]);
      const closure = pending.resolve();
      assert.equal(pending.root, root);
      assert.equal(measureSandboxData([root, closure]), charge);
    } finally { Object.setPrototypeOf = setPrototypeOf; }
  `;
  const result = spawnSync(process.execPath, ["--allow-natives-syntax", "--input-type=module", "-e", source], { encoding: "utf8", timeout: nativeProbeTimeoutMs });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});

for (const edge of ["target", "handler"]) {
  test(`built Proxy accounting handles a deep cold ${edge} chain with unlimited defaults`, async () => {
    const entry = name => JSON.stringify(new URL(`../dist/${name}.js`, import.meta.url).href);
    const source = `
      import assert from "node:assert/strict";
      import { measureSandboxData } from ${entry("interp/values")};
      import { createGuestProxy } from ${entry("interp/guest-proxy")};
      const STRESS_DEPTH = 1024;
      function chain(length) {
        const shared = {};
        let value = {};
        for (let index = 0; index < length; index++)
          value = ${JSON.stringify(edge)} === "target" ? createGuestProxy(value, shared) : createGuestProxy(shared, value);
        return value;
      }
      assert.equal(measureSandboxData([chain(STRESS_DEPTH)]), STRESS_DEPTH + 2);
      assert.equal(measureSandboxData([chain(STRESS_DEPTH + 1)]), STRESS_DEPTH + 3);
    `;
    await initializeInFreshRealm(source);
  });
}
