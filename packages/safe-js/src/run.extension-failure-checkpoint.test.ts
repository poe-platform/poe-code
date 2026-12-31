import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";

const noop = defineExtension({
  manifest: {version: 1, name: "noop", capabilities: [], globals: []},
  setup() {return {};}
});

it.each(["extension", "override"])("writes and resumes a step failure checkpoint with a no-op %s", async mode => {
  const source = "effect(); let sum=0; for(let i=0;i<20;i++)sum+=i;return sum;";
  const effect = vi.fn();
  const integration = mode === "extension" ? {extensions: [noop]} : {builtinOverrides: {}};
  let snapshot: RunSnapshot | undefined;
  let result;
  for(let slice=0;slice<20;slice++) {
    const writes: RunSnapshot[] = [];
    const execution = run(source, {...integration, snapshot, bindings: {effect: declareHostOperation(effect,"re-issue")},
      budget: new Budget({maxSteps: 45}), snapshotIntervalMs: 0,
      snapshotBackend: {async write(value) {writes.push(value as RunSnapshot);}, async read() {return undefined;}, async remove() {}}
    });
    try {result=await execution;break;}
    catch(error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    expect(writes).toHaveLength(1);
    snapshot = JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
    expect(snapshot).toEqual(writes[0]);
  }
  expect(result).toMatchObject({ok:true,returnValue:190});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves an extension run's uncaught error without repeating completed work", async () => {
  const source='effect(); throw new TypeError("failed");';
  const effect=vi.fn();
  const bindings={effect:declareHostOperation(effect,"re-issue")};
  const execution=run(source,{extensions:[noop],bindings});
  await expect(execution).rejects.toThrow("failed");
  await expect(dump(execution)).rejects.toThrow("failed");
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  await expect(run(source,{extensions:[noop],bindings,snapshot})).rejects.toThrow("failed");
  expect(effect).toHaveBeenCalledOnce();
});

it("fulfills a checkpoint request already waiting when an extension run fails", async () => {
  const execution=run('throw new Error("failed");',{extensions:[noop]});
  const captured=dump(execution,{onFailure:"checkpoint"});
  await expect(execution).rejects.toThrow("failed");
  expect(JSON.parse(await captured)).toHaveProperty("execution");
});

it("writes a checkpoint before abort closes an extension run", async () => {
  const controller=new AbortController();
  const entered=Promise.withResolvers<void>();
  const writes: RunSnapshot[]=[];
  const source='effect(); return await wait();';
  const effect=vi.fn();
  const execution=run(source,{extensions:[noop],signal:controller.signal,
    bindings:{effect:declareHostOperation(effect,"re-issue"),wait:declareHostOperation(()=>{
      entered.resolve();return new Promise(()=>{});
    },"re-issue")},
    snapshotIntervalMs:0,
    snapshotBackend:{async write(value){writes.push(value as RunSnapshot);},async read(){return undefined;},async remove(){}}
  });
  const rejected=expect(execution).rejects.toThrow("stopped");
  await entered.promise;
  await execution.pause();
  controller.abort(new Error("stopped"));
  await rejected;
  expect(writes).toHaveLength(1);
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  expect(snapshot).toEqual(writes[0]);
  expect(await run(source,{extensions:[noop],snapshot,bindings:{effect:declareHostOperation(effect,"re-issue"),
    wait:declareHostOperation(async()=>7,"re-issue")}})).toMatchObject({ok:true,returnValue:7});
  expect(effect).toHaveBeenCalledOnce();
});

it("returns a failure checkpoint when abort interrupts an in-flight dump", async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const execution = run("await wait();", {extensions: [noop], signal: controller.signal,
    bindings: {wait: declareHostOperation(() => {entered.resolve(); return new Promise(() => {});}, "re-issue")}});
  const rejected = expect(execution).rejects.toThrow("stopped");
  await entered.promise;
  const captured = dump(execution, {onFailure: "checkpoint"});
  controller.abort(new Error("stopped"));
  await rejected;
  expect(JSON.parse(await captured)).toHaveProperty("execution");
});

it("keeps the original parse error when no extension execution frame exists", async () => {
  const execution = run("const x = ;", {extensions: [noop]});
  await expect(execution).rejects.toThrow("Unexpected token");
  await expect(dump(execution, {onFailure: "checkpoint"})).rejects.toThrow("Unexpected token");
});

it("writes a checkpoint when a host operation synchronously aborts an extension run", async () => {
  const controller = new AbortController();
  const write = vi.fn();
  const execution = run("stop(); let x=0; while(x<5)x++; return x;", {
    extensions: [noop], signal: controller.signal,
    bindings: {stop: declareHostOperation(() => controller.abort(new Error("stopped")), "re-issue")},
    snapshotIntervalMs: 0,
    snapshotBackend: {async write(snapshot) {write(snapshot);}, async read() {return undefined;}, async remove() {}}
  });
  await expect(execution).rejects.toThrow("stopped");
  expect(write).toHaveBeenCalledOnce();
  expect(JSON.parse(await dump(execution, {onFailure: "checkpoint"}))).toHaveProperty("execution");
});

it.each(["top-level", "entry-point"])("resumes a synchronous abort before unwinding the %s frame", async route => {
  const controller = new AbortController();
  const stop = vi.fn(() => controller.abort(new Error("stopped")));
  const body = "try { stop(); } catch (error) {} return 1;";
  const source = route === "entry-point" ? `export default function () { ${body} }` : body;
  const options = {extensions: [noop], ...(route === "entry-point" ? {entryPointArgs: []} : {})};
  const execution = run(source, {...options, signal: controller.signal,
    bindings: {stop: declareHostOperation(stop, "re-issue")}});
  await expect(execution).rejects.toThrow("stopped");
  const snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
  for (let cycle = 0; cycle < 2; cycle++) {
    const repeated = vi.fn();
    await expect(run(source, {...options, snapshot,
      bindings: {stop: declareHostOperation(repeated, "re-issue")}}))
      .resolves.toMatchObject({ok: true, returnValue: 1});
    expect(repeated).not.toHaveBeenCalled();
  }
  expect(stop).toHaveBeenCalledOnce();
});

it("writes a checkpoint after extension data exhaustion", async () => {
  const write = vi.fn();
  const execution = run('const values=[]; for(let i=0;i<1000;i++)values.push("x".repeat(500));', {
    extensions: [noop], budget: new Budget({dataSize: 30000}), snapshotIntervalMs: 0,
    snapshotBackend: {async write(snapshot) {write(snapshot);}, async read() {return undefined;}, async remove() {}}
  });
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
  expect(write).toHaveBeenCalledOnce();
  expect(JSON.parse(await dump(execution, {onFailure: "checkpoint"}))).toHaveProperty("execution");
});

it("resumes retained data after increasing the restored budget", async () => {
  const effect = vi.fn();
  const source = 'effect(); const values=[]; for(let i=0;i<1000;i++)values.push("x".repeat(500));return [values.length,values[0]===values[999],values[999].length];';
  const bindings = {effect: declareHostOperation(effect, "re-issue")};
  const execution = run(source, {extensions: [noop], bindings, budget: new Budget({dataSize: 30000})});
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
  const checkpoint = await dump(execution, {onFailure: "checkpoint"});
  const snapshot = JSON.parse(checkpoint);
  expect(snapshot.execution).toBeDefined();
  await expect(run(source, {extensions: [noop], snapshot, bindings, budget: new Budget({dataSize: 30000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
  for (let cycle=0;cycle<2;cycle++) {
    expect(await run(source, {extensions: [noop], snapshot, bindings, budget: new Budget({dataSize: 2000000})}))
      .toMatchObject({ok: true, returnValue: [1000, true, 500]});
  }
  expect(effect).toHaveBeenCalledOnce();
  expect(await dump(execution, {onFailure: "checkpoint"})).toBe(checkpoint);
});

it("rejects an in-flight dump without the failure checkpoint policy", async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const execution = run("await wait();", {extensions: [noop], signal: controller.signal,
    bindings: {wait: declareHostOperation(() => {entered.resolve(); return new Promise(() => {});}, "re-issue")}});
  const rejected = expect(execution).rejects.toThrow("stopped");
  await entered.promise;
  const captured = expect(dump(execution)).rejects.toThrow("stopped");
  controller.abort(new Error("stopped"));
  await rejected;
  await captured;
});

it("resumes a module preparation budget failure from its compilation checkpoint", async () => {
  const source = "export const x = 1;";
  const execution = run(source, {sourceType: "module", extensions: [noop], budget: new Budget({maxSteps: 1})});
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
  await expect(dump(execution)).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
  const checkpoint = await dump(execution, {onFailure: "checkpoint"});
  const snapshot = JSON.parse(checkpoint) as RunSnapshot;
  expect(snapshot.moduleGraph).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++) {
    await expect(run(source, {sourceType: "module", extensions: [noop], snapshot}))
      .resolves.toMatchObject({ok: true, returnValue: {x: 1}});
  }
  expect(await dump(execution, {onFailure: "checkpoint"})).toBe(checkpoint);
});
