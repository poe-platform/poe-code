import {expect, it, vi} from "vitest";
import {Budget, createRealm, defineExtension, dump, run, type RunSnapshot} from "./index.js";
import {declareHostOperation} from "./interp/host-bridge.js";
import {restore} from "./restore.js";

function pendingExtension(policy: "re-issue" | "read-side-effect" = "re-issue", from = 1) {
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<unknown>();
  let result: unknown;
  const extension = defineExtension({
    manifest: {version: 1, name: "retained", capabilities: ["guest:retain"], globals: ["hold"]},
    setup(context) {
      const operation = declareHostOperation((prefix: {value: number}, first: unknown, second: unknown) => {
        result = {prefix: prefix.value, first, second};
        entered.resolve();
        return pending.promise;
      }, policy);
      return {globals: {hold: context.retainGuestArguments(operation, from)}};
    }
  });
  return {extension, entered: entered.promise, finish: () => pending.resolve(result)};
}

it.each(["run", "module", "realm", "classic"])("preserves pending retained argument identity across repeated %s restores", async mode => {
  const persistent = mode === "realm" || mode === "classic";
  const observed = "[answer.first === target, answer.second === target, answer.first.value, answer.prefix, prefix.value]";
  const source = `
    var target = {value: 1}, prefix = {value: 1};
    var pending = hold(prefix, target, target);
    target.value = 9; prefix.value = 2;
    ${mode === "classic" ? `var observed; pending.then(answer => {observed = ${observed}; done();}); mark();`
      : `mark(); var answer = await pending; ${persistent ? "var observed =" : mode === "module" ? "export const observed =" : "return"} ${observed};`}
  `;
  const read = `${mode === "classic" ? "" : "return "}observed;`;
  const expected = [true, true, 9, 1, 2];
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const host = pendingExtension();
    const marked = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const mark = vi.fn(() => {if (cycle !== 0) throw new Error("Repeated completed prefix"); marked.resolve();});
    const options = {snapshot, bindings: {mark, done: () => done.resolve()}, extensions: [host.extension], grants: ["guest:retain"]};
    const realm = persistent ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(snapshot === undefined ? source : mode === "classic" ? "" : read);
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([host.entered, task.then(() => {
        if (mode !== "classic") throw new Error("Execution completed before its host call.");
      })]);
      if (cycle === 0) await marked.promise;
      await control.pause();
      snapshot = JSON.parse(await dump(control));
      expect(snapshot!.execution ?? snapshot!.moduleGraph ?? snapshot!.rootScope).toBeDefined();
      expect(mark).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      control.resume();
      host.finish();
      try {
        const result = await task;
        expect(result).toMatchObject({ok: true});
        if (mode === "classic") await done.promise;
        if (realm !== undefined) expect(await realm.evaluate(read)).toMatchObject({ok: true, returnValue: expected});
        else expect(mode === "module" ? result.returnValue.observed : result.returnValue).toEqual(expected);
      } finally {await realm?.close();}
    }
  }
});

it("rejects malformed saved retention declarations and changed host declarations before reissuing", async () => {
  const source = `const target = {}; try {return (await hold({}, target, target)).first === target;} catch {return "caught";}`;
  const host = pendingExtension();
  const task = run(source, {extensions: [host.extension], grants: ["guest:retain"]});
  try {
    await Promise.race([host.entered, task]);
    await task.pause();
    const snapshot = JSON.parse(await dump(task));
    expect(() => restore(snapshot, {source})).not.toThrow();
    for (const retainedFrom of [-1, 0.5, 3, "1"]) {
      const invalid = structuredClone(snapshot);
      const node = Object.values(invalid.heap).find((entry: any) => entry.hostCall?.retainedFrom === 1) as any;
      node.hostCall.retainedFrom = retainedFrom;
      expect(() => restore(invalid, {source})).toThrow();
    }
    for (const from of [0, 2, 3]) {
      const replacement = pendingExtension("re-issue", from);
      await expect(run(source, {snapshot, extensions: [replacement.extension], grants: ["guest:retain"]}))
        .rejects.toThrow("changed its retained argument declaration");
    }
  } finally {
    task.resume(); host.finish();
    expect(await task).toMatchObject({ok: true, returnValue: true});
  }
});

it.each(["new (class {value = 7})", "Symbol('retained')", "function retained() {}", "new Proxy({value: 7}, {})"])(
  "restores a retained %s without converting it to copied host data", async target => {
    const source = `const target = ${target}; return (await hold({}, target, target)).first === target;`;
    const host = pendingExtension();
    const task = run(source, {extensions: [host.extension], grants: ["guest:retain"]});
    try {
      await Promise.race([host.entered, task]);
      await task.pause();
      const snapshot = JSON.parse(await dump(task));
      const replacement = pendingExtension();
      const resumed = run(source, {snapshot, extensions: [replacement.extension], grants: ["guest:retain"]});
      await Promise.race([replacement.entered, resumed]);
      replacement.finish();
      expect(await resumed).toMatchObject({ok: true, returnValue: true});
    } finally {
      task.resume(); host.finish();
      expect(await task).toMatchObject({ok: true, returnValue: true});
    }
  }
);

it("requires releasing references after their declared operation has settled", async () => {
  let release!: () => void;
  const extension = defineExtension({
    manifest: {version: 1, name: "settled", globals: ["save"], capabilities: ["guest:retain"]},
    setup(context) {
      return {globals: {save: context.retainGuestArguments(declareHostOperation(reference => {
        release = () => context.releaseGuestReference(reference);
      }, "re-issue"), 0)}};
    }
  });
  const realm = createRealm({extensions: [extension], grants: ["guest:retain"]});
  try {
    expect(await realm.evaluate("save({});")).toMatchObject({ok: true});
    await expect(dump(realm)).rejects.toThrow("require recovery for retained");
    release();
    expect(JSON.parse(await dump(realm)).rootScope).toBeDefined();
  } finally {await realm.close();}
});

it("preserves admitted strings in retained proof values while checking newly supplied strings", async () => {
  const source = `const target = {text: "x".repeat(200)}; return (await hold({}, target, target)).first === target;`;
  const host = pendingExtension("read-side-effect");
  const task = run(source, {extensions: [host.extension], grants: ["guest:retain"]});
  try {
    await Promise.race([host.entered, task]);
    await task.pause();
    const snapshot = JSON.parse(await dump(task));
    for (const existing of [true, false]) {
      const replacement = pendingExtension("read-side-effect");
      const resumed = run(source, {snapshot, extensions: [replacement.extension], grants: ["guest:retain"],
        budget: new Budget({stringLength: 32}), hostCallResumeProvider: async (request, context) => {
          await Promise.resolve();
          return {...request, outcome: {status: "fulfilled", value: context!.toSandboxValue({first: existing
            ? context!.arguments[1] : {text: "x".repeat(200)}})}};
        }});
      if (existing) expect(await resumed).toMatchObject({ok: true, returnValue: true});
      else await expect(resumed).rejects.toMatchObject({budget: "stringLength"});
    }
  } finally {task.resume(); host.finish(); expect(await task).toMatchObject({ok: true, returnValue: true});}
});

it.each([false, true])("reconnects retained callback arguments without repeating a completed callback (nested: %s)", async nested => {
  const source = `const target = {value: 0};
    const result = await hold(value => {${nested ? "value = value.nested[0];" : ""} if(value !== target) throw 0; value.value++; return value.value;}, target);
    return [result === target, target.value];`;
  const create = (changed = false) => {
    const entered = Promise.withResolvers<void>(), pending = Promise.withResolvers<unknown>();
    let reference: unknown;
    const extension = defineExtension({
      manifest: {version: 1, name: "callback", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {
        return {globals: {hold: context.retainGuestArguments(declareHostOperation(async (callback, value) => {
          expect(await callback(changed ? {value: 1} : nested ? {nested: [value]} : value)).toBe(1);
          reference = value; entered.resolve();
          return pending.promise;
        }, "re-issue"), 1)}};
      }
    });
    return {extension, entered: entered.promise, finish: () => pending.resolve(reference)};
  };
  const original = create();
  const task = run(source, {extensions: [original.extension], grants: ["guest:retain"]});
  try {
    await Promise.race([original.entered, task]);
    await task.pause();
    const snapshot = JSON.parse(await dump(task));
    const changed = create(true);
    await expect(run(source, {snapshot, extensions: [changed.extension], grants: ["guest:retain"]}))
      .rejects.toThrow("Host callback arguments changed");
    const invalid = structuredClone(snapshot);
    const call = invalid.replay.calls.find((call: any) => call.retainedCount !== undefined);
    call.retainedCount = 0;
    await expect(run(source, {snapshot: invalid, extensions: [create().extension], grants: ["guest:retain"]}))
      .rejects.toThrow("Invalid retained host argument declaration");
    for (const index of [-1, 1, 0.5]) {
      const invalid = structuredClone(snapshot);
      const nodes = invalid.replay.calls.find((call: any) => call.retainedCount !== undefined).callbacks[0].arguments.nodes;
      const atoms = nodes.flatMap((node: any) => Object.values(node.properties ?? {}).map((property: any) => property.value));
      const reference = atoms.find((value: any) => value?.tag === "retained-argument");
      expect(reference).toBeDefined();
      reference.index = index;
      await expect(run(source, {snapshot: invalid, extensions: [create().extension], grants: ["guest:retain"]}))
        .rejects.toThrow("Invalid retained host argument reference");
    }
    let saved = snapshot;
    for (let cycle = 0; cycle < 2; cycle++) {
      const next = create();
      const resumed = run(source, {snapshot: saved, extensions: [next.extension], grants: ["guest:retain"]});
      try {
        await Promise.race([next.entered, resumed]);
        await resumed.pause(); saved = JSON.parse(await dump(resumed));
      } finally {resumed.resume(); next.finish();}
      expect(await resumed).toMatchObject({ok: true, returnValue: [true, 1]});
    }
  } finally {task.resume(); original.finish(); expect(await task).toMatchObject({ok: true, returnValue: [true, 1]});}
});

it.each(["fulfilled", "rejected"] as const)("preserves retained identity in an asynchronous %s recovery proof", async status => {
  const source = `const target = {value: 7};
    try {return (await hold({}, target, target)).first === target;}
    catch (error) {return error === target;}`;
  const host = pendingExtension("read-side-effect");
  const task = run(source, {extensions: [host.extension], grants: ["guest:retain"]});
  try {
    await Promise.race([host.entered, task.then(() => {throw new Error("Missing pending host call");})]);
    await task.pause();
    const snapshot = JSON.parse(await dump(task));
    const restoredHost = pendingExtension("read-side-effect");
    const provider = vi.fn(async (request, context) => {
      await Promise.resolve();
      const reference = context.arguments[1];
      return {...request, outcome: status === "fulfilled"
        ? {status, value: context.toSandboxValue({first: reference})}
        : {status, reason: context.toSandboxValue(reference)}};
    });
    expect(await run(source, {snapshot, extensions: [restoredHost.extension], grants: ["guest:retain"], hostCallResumeProvider: provider}))
      .toMatchObject({ok: true, returnValue: true});
    expect(provider).toHaveBeenCalledOnce();
  } finally {
    task.resume(); host.finish();
    expect(await task).toMatchObject({ok: true, returnValue: true});
  }
});

it("does not readmit a retained primitive passed to a completed callback", async () => {
  const source = `const text = "x".repeat(200); return (await hold(value => value.length, text)) === text;`;
  const create = () => {
    const entered = Promise.withResolvers<void>(), pending = Promise.withResolvers<void>();
    const extension = defineExtension({
      manifest: {version: 1, name: "primitive", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {
        return {globals: {hold: context.retainGuestArguments(declareHostOperation(async (callback, value) => {
          expect(await callback(value)).toBe(200);
          entered.resolve(); await pending.promise; return value;
        }, "re-issue"), 1)}};
      }
    });
    return {extension, entered: entered.promise, finish: () => pending.resolve()};
  };
  const host = create();
  const task = run(source, {extensions: [host.extension], grants: ["guest:retain"]});
  try {
    await Promise.race([host.entered, task]);
    await task.pause();
    const snapshot = JSON.parse(await dump(task));
    const next = create();
    const resumed = run(source, {snapshot, budget: new Budget({stringLength: 32}), extensions: [next.extension], grants: ["guest:retain"]});
    try {await Promise.race([next.entered, resumed]);} finally {next.finish();}
    expect(await resumed).toMatchObject({ok: true, returnValue: true});
  } finally {task.resume(); host.finish(); expect(await task).toMatchObject({ok: true, returnValue: true});}
});

it("preserves retained shared storage also exported in copied arguments", async () => {
  const source = `const target = new SharedArrayBuffer(4);
    const answer = await hold({buffer: target}, value => {new Uint8Array(value)[0]++; return value === target;}, target);
    return [answer === target, new Uint8Array(target)[0]];`;
  const create = () => {
    const entered = Promise.withResolvers<void>(), pending = Promise.withResolvers<void>();
    const extension = defineExtension({manifest: {version: 1, name: "shared", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {return {globals: {hold: context.retainGuestArguments(declareHostOperation(async (_copied, callback, value) => {
        expect(await callback(value)).toBe(true); entered.resolve(); await pending.promise; return value;
      }, "re-issue"), 2)}};}});
    return {extension, entered: entered.promise, finish: () => pending.resolve()};
  };
  const host = create();
  const task = run(source, {extensions: [host.extension], grants: ["guest:retain"]});
  try {
    await Promise.race([host.entered, task]); await task.pause();
    const snapshot = JSON.parse(await dump(task));
    const next = create();
    const resumed = run(source, {snapshot, extensions: [next.extension], grants: ["guest:retain"]});
    try {await Promise.race([next.entered, resumed]);} finally {next.finish();}
    expect(await resumed).toMatchObject({ok: true, returnValue: [true, 1]});
  } finally {task.resume(); host.finish(); expect(await task).toMatchObject({ok: true, returnValue: [true, 1]});}
});

it.each([false, true])("accounts for callback references without charging their payload twice (primitive: %s)", async primitive => {
  const costs: number[] = [];
  for (const length of [100, 10_000]) {
    const budget = new Budget();
    const extension = defineExtension({manifest: {version: 1, name: "accounting", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {return {globals: {hold: context.retainGuestArguments(declareHostOperation(async (callback, value) => {
        const before = budget.currentDataSize;
        expect(await callback(value)).toBe(true);
        costs.push(budget.currentDataSize - before);
        context.releaseGuestReference(value);
      }, "re-issue"), 1)}};}});
    expect(await run(`const target = ${primitive ? `'x'.repeat(${length})` : `{text:'x'.repeat(${length})}`};
      await hold(value => value === target, target);`, {budget, extensions: [extension], grants: ["guest:retain"]})).toMatchObject({ok: true});
  }
  expect(costs[1] - costs[0]).toBeLessThan(100);
});

it("restores completed call results after the host releases its references", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const calls = vi.fn();
    let release: (() => void) | undefined;
    const extension = defineExtension({manifest: {version: 1, name: "completed", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {return {globals: {hold: context.retainGuestArguments(declareHostOperation(async value => {
        calls();
        release = () => context.releaseGuestReference(value);
        return value;
      }, "re-issue"), 0)}};}});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"]});
    try {
      expect(await realm.evaluate(cycle === 0
        ? `var target = new (class {value = 7}); var answer = await hold(target); return answer === target;`
        : `return answer === target;`)).toMatchObject({ok: true, returnValue: true});
      expect(calls).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      release?.();
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});
