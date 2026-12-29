import {expect, it, vi} from "vitest";
import {declareHostOperation, deepCopyFromSandbox, defineExtension, dump, run, type RunSnapshot} from "./index.js";

it.each([false, true].flatMap(extension => [false, true].map(module => ({extension, module}))))(
  "resumes an immediately cancelled host wait (extension: $extension, module: $module)", async ({extension, module}) => {
    const source = 'import {mark, wait} from "host"; mark(); ' +
      (module ? "export const value = await wait();" : "return await wait();");
    const extensions = extension ? [defineExtension({manifest: {version: 1, name: "noop"}, setup() {return {};}})] : undefined;
    const options = {extensions, ...(module ? {sourceType: "module" as const} : {})};
    const mark = vi.fn();
    let snapshot: RunSnapshot | undefined;
    for (let cancellation = 0; cancellation < 2; cancellation++) {
      const entered = Promise.withResolvers<void>();
      const controller = new AbortController();
      const execution = run(source, {...options, snapshot, signal: controller.signal,
        modules: {host: {mark, wait: () => {entered.resolve(); return new Promise(() => {});}}}});
      const rejected = expect(execution).rejects.toThrow("stopped at host entry");
      await entered.promise;
      controller.abort(new Error("stopped at host entry"));
      await rejected;
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot).toHaveProperty(module ? "moduleGraph" : "execution");
    }
    for (let cycle = 0; cycle < 2; cycle++) {
      await expect(run(source, {...options, snapshot, modules: {host: {mark, wait: async () => 7}}}))
        .resolves.toMatchObject({ok: true, returnValue: module ? {value: 7} : 7});
    }
    expect(mark).toHaveBeenCalledOnce();
  }
);

it.each(["resolve", "reject"])("keeps cancellation precedence for an already settled Promise.%s", async method => {
  const controller = new AbortController();
  const source = `const settled = Promise.${method}(1); settled.catch(() => {});
    stop(); try { await settled; return "missed"; } catch (error) { return error.message; }`;
  await expect(run(source, {signal: controller.signal,
    bindings: {stop: () => controller.abort(new Error("stopped"))}}))
    .resolves.toMatchObject({ok: true, returnValue: "stopped"});
});

it("cancels a host operation that retains the current guest job", async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const execution = run("return wait();", {signal: controller.signal, bindings: {
    wait: declareHostOperation(() => {entered.resolve(); return new Promise(() => {});}, "re-issue", {awaitResult: true})
  }});
  const rejected = expect(execution).rejects.toThrow("stopped");
  await entered.promise;
  controller.abort(new Error("stopped"));
  await rejected;
});

it.each([false, true].flatMap(extension => [false, true].flatMap(module =>
  ["guest-await", "throw", "host-await"].map(boundary => ({extension, module, boundary})))))(
  "captures failure after cancellation in a running frame (extension: $extension, module: $module, boundary: $boundary)", async ({extension, module, boundary}) => {
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const writes: RunSnapshot[] = [];
    const source = boundary === "guest-await" ? "stop(); await Promise.resolve(1);"
      : boundary === "throw" ? "await step(); fail();" : "const value = await step(); value + wait();";
    const extensions = extension ? [defineExtension({manifest: {version: 1, name: "noop"}, setup() {return {};}})] : undefined;
    const stop = () => controller.abort(new Error("stopped"));
    const execution = run(source, {extensions, ...(module ? {sourceType: "module"} : {}), signal: controller.signal,
      bindings: {stop, step: async () => 1, fail: () => {stop(); throw new Error("stopped");},
        wait: declareHostOperation(() => {entered.resolve(); return new Promise(() => {});}, "re-issue", {awaitResult: true})},
      snapshotIntervalMs: 0,
      snapshotBackend: {async write(value) {writes.push(value as RunSnapshot);}, async read() {return undefined;}, async remove() {}}
    });
    const rejected = expect(execution).rejects.toThrow("stopped");
    if (boundary === "host-await") {await entered.promise; stop();}
    await rejected;
    const snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot).toHaveProperty(module ? "moduleGraph" : "execution");
    expect(writes).toHaveLength(1);
    expect(writes[0].sourceHash).toBe(snapshot.sourceHash);
  }
);

it("preserves the abort reason for an exported host promise after execution finishes", async () => {
  const controller = new AbortController();
  const result = await run("return {pending: wait()};", {signal: controller.signal,
    bindings: {wait: () => new Promise(() => {})}});
  expect(result.ok).toBe(true);
  const pending = (deepCopyFromSandbox(result.returnValue) as {pending: Promise<unknown>}).pending;
  const rejected = expect(pending).rejects.toThrow("stopped after execution");
  controller.abort(new Error("stopped after execution"));
  await rejected;
});
