import {expect, it, vi} from "vitest";
import {createRealm} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each(["entry", "dependency", "dynamic", "callback"].flatMap(mode => [
  "Promise.reject('owned')", "(async()=>{await 0;throw 'owned'})()", "Promise.resolve().then(()=>{throw 'owned'})"
].flatMap(expression => [false, true].map(handled => ({mode, expression, handled})))))("keeps $mode module rejection $expression with its suspended operation (handled: $handled)", async ({mode, expression, handled}) => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const callbacks: unknown[] = [];
  const body = `await 0;const p=${expression};await wait();${handled ? "p.catch(()=>{});" : ""}export const result=7;`;
  const realm = createRealm({callbackScheduling: "after-prefix", bindings: {
    save: (callback: unknown) => {callbacks.push(callback);}, wait: () => {entered.resolve();return release.promise;}
  }, sourceResolver: async specifier => {
    await Promise.resolve();
    return {id: specifier, source: specifier === "first" ? "await 0;export const first=1;" : body};
  }});
  let task: Promise<unknown> | undefined;
  try {
    await realm.evaluate("save(()=>1);save(async()=>{return (await import('dependency')).result;});");
    task = mode === "callback" ? realm.startCallback(callbacks[1]).result : realm.evaluate(
      mode === "dynamic" ? "return (await import('dependency')).result;" : mode === "dependency"
        ? "import 'first';import {result} from 'dependency';export {result};" : body,
      mode === "dynamic" ? {} : {sourceType: "module", filename: "entry"}
    );
    void task.catch(()=>{});
    await Promise.race([entered.promise, task.then(value=>{throw new Error(JSON.stringify(value));})]);
    await expect(realm.startCallback(callbacks[0]).result).resolves.toBe(1);
    release.resolve();
    if (!handled) await expect(task).rejects.toMatchObject({name: "UnhandledRejectionError", message: "Unhandled guest promise rejection: owned"});
    else if (mode === "callback") await expect(task).resolves.toBe(7);
    else await expect(task).resolves.toMatchObject({ok: true});
  } finally {release.resolve();await task?.catch(()=>{});await realm.close();}
});
