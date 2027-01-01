import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each(["run", "extension", "module", "realm"].flatMap(mode =>
  ["reaction", "await"].map(kind => ({mode, kind}))))("keeps portable $mode $kind jobs paused across repeated restores", async ({mode, kind}) => {
  for (const rejected of [false, true]) {
    const handler = rejected ? "catch" : "then";
    const source = `const log=[];const a=wait(0);const b=wait(1);
      ${kind === "reaction"
        ? `a.${handler}(()=>{mark('a');log.push('a')});b.${handler}(()=>{mark('b');log.push('b')});`
        : `async function listen(p,name){try{await p}catch{}mark(name);log.push(name)}listen(a,'a');listen(b,'b');`}
      prefix();await gate();await Promise.allSettled([a,b]);${mode === "module" ? "export const result =" : "return"} log`;
    let snapshot: RunSnapshot | undefined;
    let queued: RunSnapshot | undefined;
    for (let cycle = 0; cycle < 3; cycle++) {
      const pending = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const mark = vi.fn(), prefix = vi.fn();
      const options = {snapshot, bindings: {
        wait: declareHostOperation((index: number) => pending[index].promise, "re-issue"),
        gate: declareHostOperation(() => {entered.resolve(); return gate.promise;}, "re-issue"), mark, prefix
      }, ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})};
      const realm = mode === "realm" ? createRealm(options) : undefined;
      const execution = realm ? realm.evaluate(cycle === 0 ? source : "return log;")
        : run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})});
      const control = realm ?? execution as ReturnType<typeof run>;
      const expected = rejected ? ["b", "a"] : ["a", "b"];
      try {
        await Promise.race([entered.promise, execution.then(result => {throw new Error(JSON.stringify(result));})]);
        await control.pause();
        snapshot = JSON.parse(await dump(control));
        for (const index of rejected ? [1, 0] : [0, 1]) {
          if (rejected) pending[index].reject(index); else pending[index].resolve();
        }
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(mark).not.toHaveBeenCalled();
        queued = JSON.parse(await dump(control));
      } finally {
        for (const item of pending) item.resolve();
        gate.resolve();
        if (control.executionState === "paused") control.resume();
        await execution;
        await realm?.close();
      }
      expect(await execution).toMatchObject({ok: true, returnValue: mode === "module" ? {result: expected} : expected});
      expect(mark.mock.calls).toEqual(expected.map(value => [value]));
      expect(prefix).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    }
    const mark = vi.fn(), prefix = vi.fn();
    const options = {snapshot: queued, bindings: {
      wait: declareHostOperation(() => Promise.resolve(), "re-issue"),
      gate: declareHostOperation(() => Promise.resolve(), "re-issue"), mark, prefix
    }, ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})};
    const realm = mode === "realm" ? createRealm(options) : undefined;
    try {
      const expected = rejected ? ["b", "a"] : ["a", "b"];
      const result = await (realm ? realm.evaluate("return log;") : run(source, {...options,
        ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})}));
      expect(result).toMatchObject({ok: true, returnValue: mode === "module" ? {result: expected} : expected});
      expect(mark.mock.calls).toEqual(expected.map(value => [value]));
      expect(prefix).not.toHaveBeenCalled();
    } finally {await realm?.close();}
  }
});
