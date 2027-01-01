import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each(["run", "extension", "module", "realm"].flatMap(mode => [
  "Promise.reject('boom')", "(async()=>{await 0;throw 'boom'})()", "Promise.resolve().then(()=>{throw 'boom'})"
].map(expression => ({mode, expression}))))("reports portable $mode unhandled rejection from $expression", async ({mode, expression}) => {
  const source = `await 0;${expression};${mode === "module" ? "export const result =" : "return"} 'done';`;
  const realm = mode === "realm" ? createRealm() : undefined;
  try {
    const task = realm ? realm.evaluate(source) : run(source, {
      ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {}),
      ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})
    });
    if (mode === "module") await expect(task).rejects.toMatchObject({message: "Unhandled rejection: boom", cause: {name: "UnhandledRejectionError", reason: "boom"}});
    else await expect(task).rejects.toMatchObject({name: "UnhandledRejectionError"});
  } finally {await realm?.close();}
});


it.each(["run", "extension", "module", "realm"].flatMap(mode => [
  "await Promise.reject('boom').catch(()=>{})",
  "try {await (async()=>{await 0;throw 'boom'})()} catch {}",
  "await Promise.resolve().then(()=>{throw 'boom'}).catch(()=>{})"
].map(expression => ({mode, expression}))))("allows portable $mode handled rejection from $expression", async ({mode, expression}) => {
  const source = `await 0;${expression};${mode === "module" ? "export const result =" : "return"} 'done';`;
  const realm = mode === "realm" ? createRealm() : undefined;
  try {
    const task = realm ? realm.evaluate(source) : run(source, {
      ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {}),
      ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})
    });
    await expect(task).resolves.toMatchObject({ok: true, returnValue: mode === "module" ? {result: "done"} : "done"});
  } finally {await realm?.close();}
});


it.each(["run", "extension", "module", "realm"].flatMap(mode => [false, true].map(handled => ({mode, handled}))))("restores portable $mode rejection tracking (handled=$handled)", async ({mode, handled}) => {
  const source = `await 0;prefix();const {promise,reject}=Promise.withResolvers();
    ${handled ? "promise.catch(()=>{});" : ""}await wait();reject('boom');await 0;
    ${mode === "module" ? "export const result =" : "return"} 'done';`;
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const prefix = vi.fn();
    const options = {snapshot, bindings: {prefix,
      wait: declareHostOperation(() => {entered.resolve();return release.promise;}, "re-issue")},
      ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})};
    const realm = mode === "realm" ? createRealm(options) : undefined;
    const task = realm ? realm.evaluate(cycle === 0 ? source : "return 'done';") : run(source, {...options,
      ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})});
    void task.catch(()=>{});
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(result => {throw new Error(JSON.stringify(result));})]);
      await control.pause();
      snapshot = JSON.parse(await dump(control));
      release.resolve();
      control.resume();
      if (handled) await expect(task).resolves.toMatchObject({ok: true, returnValue: mode === "module" ? {result: "done"} : "done"});
      else if (mode === "module") await expect(task).rejects.toMatchObject({message: "Unhandled rejection: boom", cause: {name: "UnhandledRejectionError", reason: "boom"}});
      else await expect(task).rejects.toMatchObject({name: "UnhandledRejectionError"});
      expect(prefix).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      release.resolve();
      if (control.executionState === "paused") control.resume();
      await task.catch(()=>{});
      await realm?.close();
    }
  }
});


it.each(["run", "extension", "module", "realm"])("keeps detached portable %s budget failures fatal", async mode => {
  const source = `await 0;(async()=>{await 0;for(let i=0;i<1000;i++);})().catch(()=>{});
    await 0;${mode === "module" ? "export const result =" : "return"} 'done';`;
  const options = {budget: new Budget({maxSteps: 150}),
    ...(mode === "extension" ? {extensions: [defineExtension({manifest: {version: 1, name: "empty"}, setup() {return {};}})]} : {})};
  const realm = mode === "realm" ? createRealm(options) : undefined;
  try {
    const task = realm ? realm.evaluate(source) : run(source, {...options,
      ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})});
    await expect(task).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
  } finally {await realm?.close();}
});
