import {expect, it} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run} from "./index.js";

const extension = defineExtension({manifest: {version: 1, name: "restore-budget", globals: []}, setup: () => ({})});

it.each(["extension", "override"].flatMap(mode => [undefined, "module" as const].map(sourceType => ({mode, sourceType}))))(
  "retains a failed $mode restore checkpoint (sourceType=$sourceType)", async ({mode, sourceType}) => {
    const integration = mode === "extension" ? {extensions: [extension]} : {builtinOverrides: {}};
    const pending = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    let marks = 0, calls = 0;
    const bindings = {mark: () => {marks++;}, wait: declareHostOperation(() => {calls++; entered.resolve(); return pending.promise;}, "re-issue")};
    const source = `mark(); const value="x".repeat(5000); await wait(); ${sourceType === "module" ? "export const result=" : "return "}value.length`;
    const expected = {ok: true, returnValue: sourceType === "module" ? {result: 5000} : 5000};
    const first = run(source, {...integration, sourceType, bindings});
    try {
      await entered.promise;
      const snapshot = JSON.parse(await dump(first));
      pending.resolve();
      expect(await first).toMatchObject(expected);
      const writes: unknown[] = [];
      const retry = run(source, {...integration, sourceType, bindings, snapshot, budget: new Budget({dataSize: 2000}),
        snapshotIntervalMs: 0, snapshotBackend: {async read() {return undefined;}, async write(value) {writes.push(value);}, async remove() {}}});
      await expect(retry).rejects.toMatchObject({code: "budgetExceeded"});
      const retained = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
      expect(retained).toEqual(snapshot);
      expect(writes).toEqual([snapshot]);
      expect(marks).toBe(1);
      expect(calls).toBe(1);
      await expect(dump(retry, {onFailure: "throw"})).rejects.toMatchObject({code: "budgetExceeded"});
      expect(await run(source, {...integration, sourceType, bindings, snapshot: retained})).toMatchObject(expected);
      expect(marks).toBe(1);
    } finally {pending.resolve(); await first;}
  }
);

it("retains a persistent realm checkpoint when restoring its heap exceeds the budget", async () => {
  const original = createRealm();
  let snapshot;
  try {
    expect(await original.evaluate('globalThis.value="x".repeat(5000)')).toMatchObject({ok: true});
    snapshot = JSON.parse(await dump(original));
  } finally {await original.close();}
  const retry = createRealm({snapshot, budget: new Budget({dataSize: 2000})});
  let retained;
  try {
    await expect(retry.evaluate("return value.length")).rejects.toMatchObject({code: "budgetExceeded"});
    retained = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
    expect(retained).toEqual(snapshot);
  } finally {await retry.close();}
  const recovered = createRealm({snapshot: retained});
  try {expect(await recovered.evaluate("return value.length")).toMatchObject({ok: true, returnValue: 5000});}
  finally {await recovered.close();}
});

it.each([false, true])("retains new callback progress after restoration (override=%s)", async override => {
  const integration = override ? {builtinOverrides: {}} : {};
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let invoke = false, marks = 0;
  const bindings = {
    mark: () => {marks++;},
    read: declareHostOperation((callback: () => unknown) => {
      entered.resolve();
      return invoke ? callback() : pending.promise;
    }, "re-issue")
  };
  const source = 'await read(() => {mark(); return "x".repeat(50000);}); return 7';
  const first = run(source, {...integration, bindings});
  try {
    await entered.promise;
    const snapshot = JSON.parse(await dump(first));
    pending.resolve();
    await first;
    invoke = true;
    const retry = run(source, {...integration, bindings, snapshot, budget: new Budget({dataSize: 10000})});
    await expect(retry).rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
    const progressed = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
    expect(progressed).not.toEqual(snapshot);
    expect(marks).toBe(1);
    expect(await run(source, {...integration, bindings, snapshot: progressed}))
      .toMatchObject({ok: true, returnValue: 7});
    expect(marks).toBe(1);
  } finally {pending.resolve(); await first;}
});
