import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each(["source", "module", "callback", "async-generator"].flatMap(mode => [false, true].map(handled => ({mode, handled}))))(
  "restores the $mode rejection owner when resuming a budget checkpoint (handled: $handled)", async ({mode, handled}) => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const callbacks: unknown[] = [];
    const prefix = vi.fn();
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callbacks.push(value);}, "read-side-effect", {
        onReplay: args => {callbacks.push(args[0]);}
      }))}};
    }});
    const realm = createRealm({snapshot, budget: new Budget({maxSteps: cycle === 0 ? (mode === "module" ? 1000 : 150) : 10000}), callbackScheduling: "after-prefix", extensions: [extension], grants: ["guest:retain"], bindings: {
      prefix, wait: declareHostOperation(() => {entered.resolve();return release.promise;}, "re-issue")
    }});
    let resumed: Promise<unknown> | undefined;
    try {
      if (cycle === 0) {
        const body = `prefix();for(let i=0;i<${mode === "module" ? 1000 : 100};i++);const p=Promise.reject("owned");await wait();${handled ? "p.catch(()=>{});" : ""}`;
        await realm.evaluate(`register(()=>1);${mode === "callback" ? `register(async()=>{await 0;${body}return 7;});` : ""}`);
        const task = mode === "callback" ? realm.startCallback(callbacks[1]).result : realm.evaluate(mode === "source" ? `${body}return 7;`
          : mode === "module" ? `${body}export const result = 7;`
          : `async function* values(){${body}yield 7;}return (await values().next()).value;`,
          mode === "module" ? {sourceType: "module", filename: "entry"} : {});
        await expect(task).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
        snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
        expect(prefix).toHaveBeenCalledOnce();
      } else {
        await realm.pause();snapshot = JSON.parse(await dump(realm));realm.resume();
        resumed = realm.evaluate("return 9;");void resumed.catch(()=>{});
        await Promise.race([entered.promise, resumed.then(value => {throw new Error(JSON.stringify(value));})]);
        await expect(realm.startCallback(callbacks[0]).result).resolves.toBe(1);
        release.resolve();
        if (handled) await expect(resumed).resolves.toMatchObject({ok: true, returnValue: 9});
        else await expect(resumed).rejects.toMatchObject({name: "UnhandledRejectionError", message: "Unhandled guest promise rejection: owned"});
        expect(prefix).not.toHaveBeenCalled();
      }
    } finally {release.resolve();if (realm.executionState === "paused") realm.resume();await resumed?.catch(()=>{});await realm.close();}
  }
});
