import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each(["source", "module", "callback"].flatMap(mode => [false, true].flatMap(after => [
  "Promise.reject('owned')", "(async()=>{await 0;throw 'owned'})()", "Promise.resolve().then(()=>{throw 'owned'})"
].map(expression => ({mode, after, expression})))))("preserves $mode ownership for $expression (created after wait: $after) across repeated checkpoints", async ({mode, after, expression}) => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const callbacks: unknown[] = [];
    const prefix = vi.fn();
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callbacks.push(value);}, "read-side-effect", {
        onReplay: args => {callbacks.push(args[0]);}
      }))}};
    }});
    const realm = createRealm({snapshot, callbackScheduling: "after-prefix", extensions: [extension], grants: ["guest:retain"], bindings: {
      prefix, wait: declareHostOperation((phase?: number) => {if (phase === 1) {second.resolve();return finish.promise;} entered.resolve();return release.promise;}, "re-issue"), done: () => done.resolve()
    }});
    let task: Promise<unknown> | undefined;
    try {
      const body = `prefix();await 0;${after ? "await wait();" : ""}const p=${expression};await wait(${after ? 1 : 0});p.catch(()=>{});done();`;
      if (cycle === 0) {
        if (mode === "callback") {
          await realm.evaluate(`register(async()=>{${body}return 7;});register(()=>1);`);
          const invocation = realm.startCallback(callbacks[0]);
          task = invocation.result;
          void task.catch(()=>{});
          await invocation.synchronous;
        } else {
          task = realm.evaluate(`register(()=>1);${body}${mode === "module" ? "export const result =" : "return"} 7;`,
            mode === "module" ? {sourceType: "module", filename: "entry"} : {});
          void task.catch(()=>{});
        }
      } else {await realm.pause();await dump(realm);realm.resume();}
      await (task === undefined ? entered.promise : Promise.race([entered.promise, task.then(value=>{throw new Error(JSON.stringify(value));})]));
      await realm.pause();
      snapshot = JSON.parse(await dump(realm));
      realm.resume();
      if (after) {release.resolve();await second.promise;}
      await expect(realm.startCallback(callbacks[mode === "callback" ? 1 : 0]).result.catch(error => {throw new Error(`cycle ${cycle}`, {cause: error});}), `cycle ${cycle}`).resolves.toBe(1);
      release.resolve();
      finish.resolve();
      await done.promise;
      await task;
      await expect(realm.evaluate("return 9;")).resolves.toMatchObject({ok: true, returnValue: 9});
      expect(prefix).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      release.resolve();
      finish.resolve();
      if (realm.executionState === "paused") realm.resume();
      await task?.catch(()=>{});
      await realm.close();
    }
  }
});

it.each([false, true])("keeps a restored callback's rejection separate when a source finishes (handled: %s)", async handled => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const release = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const callbacks: unknown[] = [];
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callbacks.push(value);}, "read-side-effect", {
        onReplay: args => {callbacks.push(args[0]);}
      }))}};
    }});
    const realm = createRealm({snapshot, callbackScheduling: "after-prefix", extensions: [extension], grants: ["guest:retain"], bindings: {
      wait: declareHostOperation((id: number) => {entered[id]!.resolve();return release[id]!.promise;}, "re-issue")
    }});
    let source: Promise<unknown> | undefined, callback: Promise<unknown> | undefined;
    try {
      if (cycle === 0) {
        await realm.evaluate(`register(async()=>{const p=Promise.reject('owned');await wait(0);${handled ? "p.catch(()=>{});" : ""}return 7;});register(()=>1);`);
        const invocation = realm.startCallback(callbacks[0]);
        callback = invocation.result;
        void callback.catch(()=>{});
        await invocation.synchronous;
        source = realm.evaluate("await wait(1);return 8;");
        void source.catch(()=>{});
      } else {await realm.pause();await dump(realm);realm.resume();}
      await Promise.all(entered.map(signal => signal.promise));
      await realm.pause();snapshot = JSON.parse(await dump(realm));realm.resume();
      release[1]!.resolve();
      await source;
      await expect(realm.evaluate("return 9;")).resolves.toMatchObject({ok: true, returnValue: 9});
      // Reconnect the original invocation so the host observes its completion too.
      callback ??= realm.startCallback(callbacks[0]).result;
      void callback.catch(()=>{});
      release[0]!.resolve();
      if (handled) await expect(callback).resolves.toBe(7);
      else await expect(callback).rejects.toMatchObject({name: "UnhandledRejectionError"});
    } finally {
      release.forEach(signal => signal.resolve());
      if (realm.executionState === "paused") realm.resume();
      await source?.catch(()=>{});await callback?.catch(()=>{});await realm.close();
    }
  }
});

it("reports a late rejection after its restored source operation finishes", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const callbacks: unknown[] = [];
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callbacks.push(value);}, "read-side-effect", {
        onReplay: args => {callbacks.push(args[0]);}
      }))}};
    }});
    const realm = createRealm({snapshot, callbackScheduling: "after-prefix", extensions: [extension], grants: ["guest:retain"], bindings: {
      wait: declareHostOperation(() => {entered.resolve();return release.promise;}, "re-issue")
    }});
    let task: Promise<unknown> | undefined;
    try {
      if (cycle === 0) {
        task = realm.evaluate("let reject;new Promise((_,fail)=>{reject=fail;});register(()=>{reject('late');});await wait();return 7;");
        void task.catch(()=>{});
      } else {await realm.pause();await dump(realm);realm.resume();}
      await entered.promise;
      await realm.pause();snapshot = JSON.parse(await dump(realm));realm.resume();
      release.resolve();await task;
      await expect(realm.evaluate("return 9;")).resolves.toMatchObject({ok: true, returnValue: 9});
      await expect(realm.startCallback(callbacks[0]).result).rejects.toMatchObject({name: "UnhandledRejectionError", message: "Unhandled guest promise rejection: late"});
    } finally {release.resolve();if (realm.executionState === "paused") realm.resume();await task?.catch(()=>{});await realm.close();}
  }
});

it.each(["thenable", "module dependency"])("restores the owner before a queued %s starts creating promises", async kind => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const checkpoint = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const mark = vi.fn();
    const callbacks: unknown[] = [];
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callbacks.push(value);}, "read-side-effect", {
        onReplay: args => {callbacks.push(args[0]);}
      }))}};
    }});
    const realm = createRealm({snapshot, callbackScheduling: "after-prefix", extensions: [extension], grants: ["guest:retain"], bindings: {
      checkpoint: declareHostOperation(() => {checkpoint.resolve();}, "re-issue"), mark,
      wait: declareHostOperation((id: number) => {if (id === 0) {checkpoint.resolve();return release.promise;} ready.resolve();return finish.promise;}, "re-issue")
    }, sourceResolver: () => ({id: "dependency", source: "await wait(0);export const x=1;"})});
    let task: Promise<unknown> | undefined;
    try {
      if (cycle === 0) {
        await realm.evaluate("register(()=>1);");
        task = realm.evaluate(kind === "thenable"
          ? "let p;Promise.resolve({then(resolve){p=Promise.reject('owned');mark();resolve();}});checkpoint();await wait(1);p.catch(()=>{});return 7;"
          : "import 'dependency';const p=Promise.reject('owned');mark();await wait(1);p.catch(()=>{});export const result=7;",
          kind === "module dependency" ? {sourceType: "module", filename: "entry"} : {});
        void task.catch(()=>{});
        await Promise.race([checkpoint.promise, task.then(value=>{throw new Error(JSON.stringify(value));})]);
      }
      await realm.pause();
      snapshot = JSON.parse(await dump(realm));
      expect(mark).not.toHaveBeenCalled();
      realm.resume();release.resolve();
      await ready.promise;
      await expect(realm.startCallback(callbacks[0]).result).resolves.toBe(1);
      finish.resolve();await task;
      await expect(realm.evaluate("return 9;")).resolves.toMatchObject({ok: true, returnValue: 9});
      expect(mark).toHaveBeenCalledExactlyOnceWith();
    } finally {release.resolve();finish.resolve();if (realm.executionState === "paused") realm.resume();await task?.catch(()=>{});await realm.close();}
  }
});

it.each(["source", "callback"])("preserves a restored %s import owner while its resolver is pending", async mode => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const resolving = Promise.withResolvers<void>(), load = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const callbacks: unknown[] = [];
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callbacks.push(value);}, "read-side-effect", {
        onReplay: args => {callbacks.push(args[0]);}
      }))}};
    }});
    const realm = createRealm({snapshot, callbackScheduling: "after-prefix", extensions: [extension], grants: ["guest:retain"], bindings: {
      wait: declareHostOperation(() => {entered.resolve();return finish.promise;}, "re-issue")
    }, sourceResolver: async () => {
      resolving.resolve();await load.promise;
      return {id: "dependency", source: "const p=Promise.reject('owned');await wait();p.catch(()=>{});export const result=7;"};
    }});
    let task: Promise<unknown> | undefined;
    try {
      if (cycle === 0) {
        await realm.evaluate("register(()=>1);register(async()=>{return (await import('dependency')).result;});");
        task = mode === "source" ? realm.evaluate("return (await import('dependency')).result;") : realm.startCallback(callbacks[1]).result;
        void task.catch(()=>{});
        await resolving.promise;
      }
      await realm.pause();snapshot = JSON.parse(await dump(realm));realm.resume();
      await resolving.promise;load.resolve();await entered.promise;
      await expect(realm.startCallback(callbacks[0]).result).resolves.toBe(1);
      finish.resolve();await task;
      await expect(realm.evaluate("return 9;")).resolves.toMatchObject({ok: true, returnValue: 9});
    } finally {load.resolve();finish.resolve();if (realm.executionState === "paused") realm.resume();await task?.catch(()=>{});await realm.close();}
  }
});
