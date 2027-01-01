import {expect, it, vi} from "vitest";
import {createRealm, dump, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each(([undefined, "after-prefix"] as const).flatMap(callbackScheduling => [
  "Promise.reject('owned')", "(async()=>{await 0;throw 'owned'})()", "Promise.resolve().then(()=>{throw 'owned'})"
].map(expression => ({callbackScheduling, expression}))))("keeps a suspended portable source's $expression separate in $callbackScheduling mode", async ({callbackScheduling, expression}) => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let callback: unknown;
  const realm = createRealm({callbackScheduling, bindings: {
    save: (value: unknown) => {callback = value;}, wait: () => {entered.resolve();return release.promise;}
  }});
  let source: Promise<unknown> | undefined;
  try {
    await realm.evaluate("save(()=>1);");
    source = realm.evaluate(`await 0;const p=${expression};await wait();p.catch(()=>{});return 7;`);
    void source.catch(()=>{});
    await Promise.race([entered.promise, source.then(value=>{throw new Error(JSON.stringify(value));})]);
    const other = realm.startCallback(callback);
    await expect(other.result).resolves.toBe(1);
    await other.synchronous;
    release.resolve();
    await expect(source).resolves.toMatchObject({ok: true, returnValue: 7});
  } finally {release.resolve();await source?.catch(()=>{});await realm.close();}
});

it.each(["source", "callback"].flatMap(completing => [
  "Promise.reject('owned')", "(async()=>{await 0;throw 'owned'})()", "Promise.resolve().then(()=>{throw 'owned'})"
].map(expression => ({completing, expression}))))("keeps a suspended portable callback's $expression separate from another $completing", async ({completing, expression}) => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const callbacks: unknown[] = [];
  const realm = createRealm({callbackScheduling: "after-prefix", bindings: {
    save: (value: unknown) => {callbacks.push(value);}, wait: () => {entered.resolve();return release.promise;}
  }});
  let pending: Promise<unknown> | undefined;
  try {
    await realm.evaluate(`save(async()=>{await 0;const p=${expression};await wait();p.catch(()=>{});return 7;});save(()=>1);`);
    const invocation = realm.startCallback(callbacks[0]);
    pending = invocation.result;
    void pending.catch(()=>{});
    await invocation.synchronous;
    await Promise.race([entered.promise, pending.then(value=>{throw new Error(JSON.stringify(value));})]);
    if (completing === "source") await expect(realm.evaluate("return 1;")).resolves.toMatchObject({ok: true, returnValue: 1});
    else {
      const other = realm.startCallback(callbacks[1]);
      await expect(other.result).resolves.toBe(1);
      await other.synchronous;
    }
    release.resolve();
    await expect(pending).resolves.toBe(7);
  } finally {release.resolve();await pending?.catch(()=>{});await realm.close();}
});

it.each(["source", "callback"])("reports a portable rejection after its %s owner has completed", async owner => {
  const callbacks: unknown[] = [];
  const realm = createRealm({callbackScheduling: "after-prefix", bindings: {save: (value: unknown) => {callbacks.push(value);}}});
  try {
    await realm.evaluate(`let reject;save(async()=>{await 0;new Promise((_,fail)=>{reject=fail});return 1;});save(()=>{reject('late');return 2});`);
    if (owner === "source") await realm.evaluate("await 0;new Promise((_,fail)=>{reject=fail});return 1;");
    else await expect(realm.startCallback(callbacks[0]).result).resolves.toBe(1);
    await expect(realm.startCallback(callbacks[1]).result).rejects.toMatchObject({name: "UnhandledRejectionError", message: "Unhandled guest promise rejection: late"});
  } finally {await realm.close();}
});

it("reports the completing portable callback's own rejection while another source is suspended", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let callback: unknown;
  const realm = createRealm({callbackScheduling: "after-prefix", bindings: {
    save: (value: unknown) => {callback = value;}, wait: () => {entered.resolve();return release.promise;}
  }});
  let source: Promise<unknown> | undefined;
  try {
    await realm.evaluate("save(async()=>{await 0;Promise.reject('callback');return 1});");
    source = realm.evaluate("await 0;const p=Promise.reject('source');await wait();p.catch(()=>{});return 7;");
    void source.catch(()=>{});
    await Promise.race([entered.promise, source.then(value=>{throw new Error(JSON.stringify(value));})]);
    await expect(realm.startCallback(callback).result).rejects.toMatchObject({name: "UnhandledRejectionError", message: "Unhandled guest promise rejection: callback"});
  } finally {release.resolve();await source?.catch(()=>{});await realm.close();}
});

it("keeps a portable generator's registered reaction with its source when a callback resumes it", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), reacted = Promise.withResolvers<void>();
  let callback: unknown;
  const realm = createRealm({callbackScheduling: "after-prefix", bindings: {
    save: (value: unknown) => {callback = value;}, wait: () => {entered.resolve();return release.promise;},
    reacted: () => reacted.resolve(), reactionWait: () => reacted.promise
  }});
  let source: Promise<unknown> | undefined;
  try {
    await realm.evaluate(`let caughtLater;let release;const pending=new Promise(resolve=>{release=resolve});
      const iterator=(function*(){pending.then(()=>{caughtLater=Promise.reject('registered');reacted();});yield 0;release();return 1;})();
      save(async()=>{iterator.next();await reactionWait();return 1;});`);
    source = realm.evaluate("iterator.next();await wait();caughtLater.catch(()=>{});return 7;");
    void source.catch(()=>{});
    await Promise.race([entered.promise, source.then(value=>{throw new Error(JSON.stringify(value));})]);
    const other = realm.startCallback(callback);
    await expect(other.result).resolves.toBe(1);
    await other.synchronous;
    release.resolve();
    await expect(source).resolves.toMatchObject({ok: true, returnValue: 7});
  } finally {release.resolve();await source?.catch(()=>{});await realm.close();}
});


it("retains the portable caller job after joining idle realm restoration", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const realm = createRealm({snapshot, callbackScheduling: "after-prefix"});
    try {
      await expect(realm.evaluate("return 0;")).resolves.toMatchObject({ok: true, returnValue: 0});
      snapshot = JSON.parse(await dump(realm));
      await expect(realm.evaluate("await 0;return 1;")).resolves.toMatchObject({ok: true, returnValue: 1});
    } finally {await realm.close();}
  }
});
