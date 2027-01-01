import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each([false, true])("reports fatal portable thenable job errors after settlement=%s", async settled => {
  const source = `return await Promise.resolve({then(resolve){${settled ? "resolve(7);" : ""}for(let i=0;i<1000;i++);}})`;
  await expect(run(source, {budget: new Budget({maxSteps: 100})})).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
});

it("reports a foreign portable async function's budget error once", async () => {
  const foreign = (await run("return eval")).returnValue;
  await expect(run('return await foreign("(async()=>{await 0;for(let i=0;i<1000;i++);return 42})()")', {
    bindings: {foreign}, budget: new Budget({maxSteps: 100})
  })).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
});

it.each(["run", "extension", "module", "realm"])("restores queued thenable jobs in portable %s execution", async mode => {
  const source = `var log=[];const value={get then(){prefix();return resolve=>{mark();log.push('then');resolve()}}};
    Promise.resolve(value);checkpoint();log.push('sync');await 0;
    ${mode === "module" ? "export const result =" : "return"} log;`;
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const entered = Promise.withResolvers<void>();
    const prefix = vi.fn(), mark = vi.fn();
    const options = {snapshot, bindings: {prefix, mark,
      checkpoint: declareHostOperation(() => entered.resolve(), "re-issue")},
      ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})};
    const realm = mode === "realm" ? createRealm(options) : undefined;
    const task = realm ? realm.evaluate(cycle === 0 ? source : "return log;") : run(source, {...options,
      ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})});
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      if (cycle === 0) {
        await Promise.race([entered.promise, task.then(result => {throw new Error(JSON.stringify(result));})]);
        await control.pause();
        expect(mark).not.toHaveBeenCalled();
        snapshot = JSON.parse(await dump(control));
        control.resume();
      } else {
        await control.pause();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(mark).not.toHaveBeenCalled();
        snapshot = JSON.parse(await dump(control));
        control.resume();
      }
      const expected = ["sync", "then"];
      expect(await task).toMatchObject({ok: true, returnValue: mode === "module" ? {result: expected} : expected});
      expect(mark).toHaveBeenCalledTimes(1);
      expect(prefix).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      if (control.executionState === "paused") control.resume();
      await task;
      await realm?.close();
    }
  }
});

it.each(["run", "extension", "module", "realm"].flatMap(mode => [false, true].map(nested => ({mode, nested}))))("preserves thenable job ordering in portable $mode execution (nested=$nested)", async ({mode, nested}) => {
  const source = `const log=[];await 0;
    const inner={get then(){log.push('get');return resolve=>{log.push('then');resolve()}}};
    const value=${nested ? "{then(resolve){log.push('outer');resolve(inner);log.push('tail')}}" : 'inner'};
    const p=Promise.resolve(value);log.push('sync');await p;log.push('after');
    ${mode === "module" ? "export const result =" : "return"} log;`;
  const realm = mode === "realm" ? createRealm() : undefined;
  try {
    const result = await (realm ? realm.evaluate(source) : run(source, {
      ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {}),
      ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})
    }));
    const expected = nested ? ["sync", "outer", "get", "tail", "then", "after"] : ["get", "sync", "then", "after"];
    expect(result).toMatchObject({ok: true, returnValue: mode === "module" ? {result: expected} : expected});
  } finally {await realm?.close();}
});
