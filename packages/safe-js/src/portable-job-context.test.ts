import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";
import {SandboxJobQueue, captureJobScheduler} from "./interp/jobs.js";
import {runResources, type RunResources} from "./interp/resources.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it("keeps each queued job's resources separate under stack-scoped context", async () => {
  const queue = new SandboxJobQueue();
  const first: RunResources = {signal: new AbortController().signal, referenceReleases: new Set(), add() {}};
  const second: RunResources = {signal: new AbortController().signal, referenceReleases: new Set(), add() {}};
  const jobs = [first, second].map(resources => runResources.run(resources, () => queue.run(() => runResources.getStore())));
  expect(await Promise.all(jobs)).toEqual([first, second]);
  expect(runResources.getStore()).toBeUndefined();
});

it("restores a captured external notice's resource owner under stack-scoped context", async () => {
  const resources: RunResources = {signal: new AbortController().signal, referenceReleases: new Set(), add() {}};
  const schedule = await runResources.run(resources, () => new SandboxJobQueue().run(() => captureJobScheduler()));
  expect(await schedule(() => runResources.getStore())).toBe(resources);
  expect(runResources.getStore()).toBeUndefined();
});

it.each(["run", "extension", "module", "realm"])("preserves finalization ownership in portable %s execution", async mode => {
  const body = "await Promise.resolve(); const registry = new FinalizationRegistry(() => {}); const target = {}; registry.register(target, 7, target);";
  const source = `${body}${mode === "module" ? "export const result =" : "return"} registry.unregister(target);`;
  const extensions = mode === "extension" ? [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})] : undefined;
  const realm = mode === "realm" ? createRealm() : undefined;
  try {
    const result = await (realm ? realm.evaluate(source) : run(source, {extensions, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})}));
    expect(result).toMatchObject({ok: true, returnValue: mode === "module" ? {result: true} : true});
  } finally {await realm?.close();}
});

it.each(["run", "extension", "module", "realm"])("restores finalization owners across portable %s checkpoints", async mode => {
  let snapshot: RunSnapshot | undefined;
  const body = "function make(){return new FinalizationRegistry(() => {});} var registry = make(); var target = {}; registry.register(target, 7, target); prefix(); await wait(); var next = make();";
  const source = `${body}${mode === "module" ? "export const result =" : "return"} registry.unregister(target) && next instanceof FinalizationRegistry;`;
  for (let cycle = 0; cycle < 3; cycle++) {
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const prefix = vi.fn();
    const extensions = mode === "extension" ? [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})] : undefined;
    const options = {snapshot, extensions, bindings: {prefix, wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue")}};
    const realm = mode === "realm" ? createRealm(options) : undefined;
    const task = realm ? realm.evaluate(cycle === 0 ? source : "return next instanceof FinalizationRegistry;")
      : run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})});
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(result => {throw new Error(JSON.stringify(result));})]);
      await control.pause(); snapshot = JSON.parse(await dump(control));
      control.resume(); finish.resolve();
      expect(await task).toMatchObject({ok: true, returnValue: mode === "module" ? {result: true} : true});
      expect(prefix).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      if (control.executionState === "paused") control.resume();
      finish.resolve(); await task.catch(() => undefined); await realm?.close();
    }
  }
});
