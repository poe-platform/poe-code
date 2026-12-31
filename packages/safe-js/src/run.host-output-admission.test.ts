import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, restore, run} from "./index.js";

it.each([false, true].flatMap(extension => [false, true].map(asynchronous => ({extension, asynchronous}))))(
  "retains a completed host result before string admission (extension=$extension, asynchronous=$asynchronous)",
  async ({extension, asynchronous}) => {
    const source = "prefix(); return await read();";
    const value = "x".repeat(256);
    const prefix = vi.fn();
    const read = vi.fn(() => asynchronous ? Promise.resolve(value) : value);
    const extensions = extension ? [] : undefined;
    const task = run(source, {extensions, bindings: {prefix: () => prefix(), read: () => read()}, budget: new Budget({stringLength: 128})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(prefix).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const repeated = vi.fn(() => {throw new Error("Repeated completed host operation");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const resumed = run(source, {extensions, snapshot, bindings: {prefix: () => repeated(), read: () => repeated()},
        budget: new Budget({stringLength: cycle === 0 ? 192 : 512})});
      if (cycle === 0) {
        await expect(resumed).rejects.toMatchObject({budget: "stringLength", limit: 192});
        snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
      } else expect(await resumed).toMatchObject({ok: true, returnValue: value});
    }
    expect(repeated).not.toHaveBeenCalled();
  }
);

it.each(["Reflect.apply(read, null, [])", "read.bind(null)()", "new Proxy(read, {})()", "read.call(null)", "await Promise.resolve().then(read)"])(
  "recovers result admission through %s", async expression => {
    const source = `prefix(); return ${expression};`;
    const value = "x".repeat(256);
    let calls = 0;
    const task = run(source, {bindings: {prefix: () => {calls++;}, read: () => {calls++; return value;}},
      budget: new Budget({stringLength: 128})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot: structuredClone(snapshot),
      bindings: {prefix: () => {throw new Error("repeated prefix");}, read: () => {throw new Error("repeated read");}}}))
      .toMatchObject({ok: true, returnValue: value});
    expect(calls).toBe(2);
  }
);

it.each([false, true].flatMap(extension => [false, true].flatMap(asynchronous => ["object", "array"].map(kind => ({extension, asynchronous, kind})))))(
  "resumes a partial host $kind copy (extension=$extension, asynchronous=$asynchronous)", async ({extension, asynchronous, kind}) => {
    const extensions = extension ? [] : undefined;
    const first = {value: 7};
    const value = kind === "array" ? [first, "x".repeat(256), first] : {first, text: "x".repeat(256), alias: first};
    const objects = new Map<object, string>([[first, "first"], [value, "result"]]);
    const hostInputIdentity = {id: (object: object | symbol) => objects.get(object as object)!,
      resolve: (id: string) => id === "first" ? first : value};
    const source = `const value = await read(); return ${kind === "array" ? "[value[0] === value[2], value[1].length]" : "[value.first === value.alias, value.text.length]"};`;
    let calls = 0;
    const task = run(source, {extensions, hostInputIdentity, bindings: {read: () => {calls++; return asynchronous ? Promise.resolve(value) : value;}},
      budget: new Budget({stringLength: 128})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    for (let cycle = 0; cycle < 2; cycle++) {
      const resumed = run(source, {snapshot, extensions, hostInputIdentity, bindings: {read: () => {throw new Error("repeated read");}},
        budget: new Budget({stringLength: cycle === 0 ? 192 : 512})});
      if (cycle === 0) {
        await expect(resumed).rejects.toMatchObject({budget: "stringLength", limit: 192});
        snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
      } else expect(await resumed).toMatchObject({ok: true, returnValue: [true, 256]});
    }
    expect(calls).toBe(1);
  }
);

it.each([false, true])("retains a host string before memory admission (asynchronous=%s)", async asynchronous => {
  const source = "return await read();";
  const value = "x".repeat(4096);
  const calibration = new Budget({dataSize: 1000000});
  let limit = 0;
  await run(source, {budget: calibration, bindings: {read: () => {
    limit = calibration.peakDataSize;
    return asynchronous ? Promise.resolve(value) : value;
  }}});
  let calls = 0;
  const task = run(source, {budget: new Budget({dataSize: limit}), bindings: {read: () => {
    calls++; return asynchronous ? Promise.resolve(value) : value;
  }}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  expect(calls).toBe(1);
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot, bindings: {read: () => {throw new Error("repeated read");}}}))
    .toMatchObject({ok: true, returnValue: value});
});

it.each([false, true])("rejects inconsistent saved host output (asynchronous=%s)", async asynchronous => {
  const source = "return await read();";
  const task = run(source, {bindings: {read: () => asynchronous ? Promise.resolve("x".repeat(256)) : "x".repeat(256)},
    budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const outputId = Object.values(snapshot.heap).flatMap((node: any) => node.operation === "Host.output" ? [node.state.id]
    : node.hostCall?.output === undefined ? [] : [node.hostCall.output.id])[0];
  expect(outputId).toBeDefined();
  for (const corrupt of [
    (input: any) => {input.names = ["other"];},
    (input: any) => {input.frames = [];},
    (input: any) => {input.modules = [];},
    (input: any, heap: any) => {heap[input.copied.id].entries.value = 7;}
  ]) {
    const invalid = structuredClone(snapshot);
    corrupt(invalid.heap[outputId], invalid.heap);
    expect(() => restore(invalid, {source})).toThrow();
  }
});

it.each([false, true])("preserves a completed module operation and callback (extension=%s)", async extension => {
  const source = 'import {read} from "host"; let count = 0; const value = await read(() => {count++; mark();}); return [count, value.length];';
  let reads = 0, marks = 0;
  const read = declareHostOperation(async (callback: () => Promise<void>) => {
    reads++; await callback(); return "x".repeat(256);
  }, "read-side-effect");
  const extensions = extension ? [] : undefined;
  const task = run(source, {extensions, modules: {host: {read}}, bindings: {mark: () => {marks++;}},
    budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot, extensions,
    modules: {host: {read: declareHostOperation(() => {throw new Error("repeated module operation");}, "read-side-effect")}},
    bindings: {mark: () => {throw new Error("repeated callback");}}}))
    .toMatchObject({ok: true, returnValue: [1, 256]});
  expect([reads, marks]).toEqual([1, 1]);
});

it("retains a synchronous result from an awaitResult operation", async () => {
  const source = "return read();";
  let calls = 0;
  const task = run(source, {bindings: {read: declareHostOperation(() => {calls++; return "x".repeat(256);},
    "re-issue", {awaitResult: true})}, budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {read: declareHostOperation(() => {throw new Error("repeated read");},
    "re-issue", {awaitResult: true})}})).toMatchObject({ok: true, returnValue: "x".repeat(256)});
  expect(calls).toBe(1);
});

it("does not turn missing output journal ownership into a guest exception", async () => {
  const source = 'try { return read(); } catch { return "caught"; }';
  const task = run(source, {bindings: {read: () => "x".repeat(256)}, budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap).find((node: any) => node.operation === "Host.output") as any;
  frame.key += "-missing";
  await expect(run(source, {snapshot, bindings: {read: () => {throw new Error("repeated read");}}}))
    .rejects.toMatchObject({name: "HostCallResumabilityError"});
});

it("preserves shared buffer storage across a partial result copy", async () => {
  const buffer = new ArrayBuffer(4);
  const first = new Uint8Array(buffer), second = new Uint16Array(buffer);
  first[0] = 7;
  const value = {first, text: "x".repeat(256), second};
  const objects = [buffer, first, second, value];
  const hostInputIdentity = {id: (object: object | symbol) => String(objects.indexOf(object as never)),
    resolve: (id: string) => objects[Number(id)]!};
  const source = "const value = read(); return [value.first.buffer === value.second.buffer, value.first[0], value.second[0]];";
  const task = run(source, {hostInputIdentity, bindings: {read: () => value}, budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  first[0] = 99;
  expect(await run(source, {snapshot, hostInputIdentity, bindings: {read: () => {throw new Error("repeated read");}}}))
    .toMatchObject({ok: true, returnValue: [true, 7, 7]});
});
