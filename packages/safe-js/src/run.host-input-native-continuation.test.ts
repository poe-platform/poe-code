import {expect, it} from "vitest";
import {Temporal} from "temporal-polyfill/full/implementation";
import {Budget, dump, run} from "./index.js";

it("retains a boxed primitive read before its string allocation fails", async () => {
  const input = Object("x".repeat(256));
  const source = "return String(input).length";
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = Object("changed");
  expect(await run(source, {snapshot, hostInputIdentity: {id: () => "input", resolve: () => replacement}}))
    .toMatchObject({ok: true, returnValue: 256});
});

it.each(["boxed", "temporal"])("retains %s slots and descriptors across a nested input checkpoint", async kind => {
  const create = (changed: boolean) => Object.defineProperties(kind === "boxed" ? Object(changed ? 99 : 7)
    : new Temporal.PlainDate(changed ? 2000 : 2026, 12, 30), {
    tag: {value: changed ? 99 : 3, enumerable: true},
    large: {value: changed ? "changed" : "x".repeat(256), enumerable: true, configurable: true, writable: true}
  });
  const input = create(false);
  const source = `return [${kind === "boxed" ? "Number(input)" : "input.year"}, input.tag, input.large.length,
    Object.getOwnPropertyDescriptor(input,"tag").writable]`;
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = create(true);
  expect(await run(source, {snapshot, hostInputIdentity: {id: () => "input", resolve: () => replacement}}))
    .toMatchObject({ok: true, returnValue: [kind === "boxed" ? 7 : 2026, 3, 256, false]});
});

it.each(["message", "metadata", "data"])("retains Error %s across an input checkpoint", async phase => {
  const create = (changed: boolean) => Object.assign(phase === "data"
    ? new AggregateError([changed ? "changed" : "x".repeat(256)], "outer")
    : new TypeError(phase === "message" && !changed ? "x".repeat(256) : "message"), {
    code: phase === "metadata" && !changed ? "x".repeat(256) : "code"
  });
  const input = create(false);
  const errors = (input as AggregateError).errors;
  const source = phase === "data" ? "return [input.name,input.errors[0].length]"
    : `return [input.name,input.${phase === "message" ? "message" : "code"}.length]`;
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === input ? "error" : "errors", resolve: id => id === "error" ? input : errors}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = create(true), replacementErrors = (replacement as AggregateError).errors;
  expect(await run(source, {snapshot, hostInputIdentity: {
    id: value => value === replacement ? "error" : "errors", resolve: id => id === "error" ? replacement : replacementErrors
  }})).toMatchObject({ok: true, returnValue: [phase === "data" ? "AggregateError" : "TypeError", 256]});
});

it("reads Temporal property descriptors after preceding values have been copied", async () => {
  const input = new Temporal.PlainDate(2026, 12, 30) as Temporal.PlainDate & {first?: () => number; later?: number};
  const first = () => 7;
  Object.defineProperty(first, "name", {get() {input.later = 9; return "first";}});
  Object.assign(input, {first, later: 3});
  expect(await run("return input.later", {bindings: {input}})).toMatchObject({ok: true, returnValue: 9});
});

it("reads remaining Error metadata only after the preceding value is admitted", async () => {
  const input = Object.assign(new Error("message"), {code: "x".repeat(256), path: "before"});
  const source = "return [input.code.length,input.path]";
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = Object.assign(new Error("message"), {code: "changed", path: "after"});
  expect(await run(source, {snapshot, hostInputIdentity: {id: () => "input", resolve: () => replacement}}))
    .toMatchObject({ok: true, returnValue: [256, "after"]});
});

it.each(["buffer", "typed", "view"])("retains %s bytes and backing aliases across an input checkpoint", async kind => {
  const buffer = new ArrayBuffer(8);
  new Uint8Array(buffer)[0] = 7;
  const input = Object.assign(kind === "buffer" ? buffer : kind === "typed" ? new Uint8Array(buffer) : new DataView(buffer), {large: "x".repeat(256)});
  const source = `return [${kind === "buffer" ? "new Uint8Array(input)[0]" : kind === "typed" ? "input[0]" : "input.getUint8(0)"},
    later[0], later.buffer === ${kind === "buffer" ? "input" : "input.buffer"}, input.large.length]`;
  const task = run(source, {bindings: {input, later: new Uint8Array(buffer)}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === buffer ? "buffer" : "input", resolve: id => id === "buffer" ? buffer : input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacementBuffer = new ArrayBuffer(8);
  new Uint8Array(replacementBuffer)[0] = 99;
  const replacement = kind === "buffer" ? replacementBuffer : kind === "typed" ? new Uint8Array(replacementBuffer) : new DataView(replacementBuffer);
  expect(await run(source, {snapshot, bindings: {later: new Uint8Array(replacementBuffer)}, hostInputIdentity: {
    id: value => value === replacementBuffer ? "buffer" : "input", resolve: id => id === "buffer" ? replacementBuffer : replacement
  }})).toMatchObject({ok: true, returnValue: [7, 7, true, 256]});
});

it.each(["buffer", "typed", "view"])("checks %s property names before copying their values", async kind => {
  const input = kind === "buffer" ? new ArrayBuffer(8) : kind === "typed" ? new Uint8Array(8) : new DataView(new ArrayBuffer(8));
  Object.defineProperty(input, "x".repeat(256), {value: 7, enumerable: true});
  await expect(run("return 1", {bindings: {input}, budget: new Budget({stringLength: 128})}))
    .rejects.toMatchObject({budget: "stringLength", current: 256});
});

it("uses the supplied globals in a realm initialized while restoring host inputs", async () => {
  const input = Object.assign(new Uint8Array([7]), {large: "x".repeat(256)});
  const source = 'console.log("resumed"); return [input[0], Date.now(), Math.random()]';
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === input ? "input" : "buffer", resolve: id => id === "input" ? input : input.buffer}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const output: unknown[] = [];
  expect(await run(source, {snapshot, hostInputIdentity: {id: value => value === input ? "input" : "buffer", resolve: id => id === "input" ? input : input.buffer},
    clock: {now: () => 1234, snapshot: () => undefined},
    random: {seed: 1, next: () => 0.25, snapshot: () => 1},
    sink: {log: value => output.push(value), error: () => {}}
  })).toMatchObject({ok: true, returnValue: [7, 1234, 0.25]});
  expect(output).toEqual(["resumed"]);
});

it.each(["compile", "properties"])("resumes RegExp input %s without rereading completed data", async phase => {
  const input = Object.assign(new RegExp(phase === "compile" ? "a".repeat(256) : "a+", "g"), {large: "x".repeat(256)});
  input.lastIndex = 2;
  const source = "return [input.source, input.flags, input.lastIndex, input.large.length]";
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = Object.assign(/changed/i, {large: "new"});
  replacement.lastIndex = 9;
  expect(await run(source, {snapshot, hostInputIdentity: {id: () => "input", resolve: () => replacement}}))
    .toMatchObject({ok: true, returnValue: phase === "compile" ? ["a".repeat(256), "g", 9, 3] : ["a+", "g", 2, 256]});
});

it("advances native RegExp parsing across repeated input checkpoints", async () => {
  const input = new RegExp("a".repeat(128));
  const source = "return input.source.length";
  let reads = 0;
  let snapshot;
  let result;
  let checkpoints = 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    const task = run(source, {snapshot, bindings: {get input() {reads++; return input;}}, budget: new Budget({maxSteps: 300}),
      hostInputIdentity: {id: () => "input", resolve: () => input}});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    checkpoints++;
  }
  expect(result).toMatchObject({ok: true, returnValue: 128});
  expect(checkpoints).toBeGreaterThan(1);
  expect(reads).toBe(1);
});

it("resumes partially copied function properties without rereading completed metadata", async () => {
  let reads = 0;
  const leaf = () => 7;
  Object.defineProperty(leaf, "name", {get() {reads++; return "leaf";}, configurable: true});
  const fn = Object.assign(() => 0, {first: leaf, ["x".repeat(10000)]: leaf});
  const source = "return [fn.first(), fn.first.length, fn.first === alias]";
  const task = run(source, {bindings: {fn, alias: leaf}, budget: new Budget({dataSize: 8192}),
    hostInputIdentity: {id: value => value === fn ? "fn" : "leaf", resolve: id => id === "fn" ? fn : leaf}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  const completedReads = reads;
  expect(completedReads).toBeGreaterThan(0);
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = () => 9;
  Object.defineProperty(replacement, "name", {get() {throw new Error("Repeated completed metadata");}});
  expect(await run(source, {snapshot, bindings: {alias: replacement},
    hostInputIdentity: {id: value => value === fn ? "fn" : "leaf", resolve: id => id === "fn" ? fn : replacement}}))
    .toMatchObject({ok: true, returnValue: [9, 0, true]});
  expect(reads).toBe(completedReads);
});

it("retains a guest Error's brand and copied properties during input recovery", async () => {
  const created = await run('return new TypeError("saved")');
  if (!created.ok || typeof created.returnValue !== "object" || created.returnValue === null) throw new Error("Missing guest Error");
  const input = Object.assign(created.returnValue, {large: "x".repeat(256)});
  const source = 'return [input.name, input.message, input.large.length, Reflect.ownKeys(input).includes("stack")]';
  const task = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  Object.assign(input, {message: "changed", large: "changed"});
  expect(await run(source, {snapshot, hostInputIdentity: {id: () => "input", resolve: () => input}}))
    .toMatchObject({ok: true, returnValue: ["TypeError", "saved", 256, true]});
});
