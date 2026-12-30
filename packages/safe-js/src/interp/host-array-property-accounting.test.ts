import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {declareHostOperation, wrapCallerInjectedBindings} from "./host-bridge.js";
import {cloneSandboxValue, deepCopyToSandbox, isSandboxClosure, measureSandboxData} from "./values.js";
import {dump, run} from "../index.js";
import {parseModule} from "../parse/parser.js";
import {serialize} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";
import {decodeReplayData, encodeReplayData} from "../snapshot/replay-data.js";

it.each(["payload", "01", "4294967295", "-0", ""])("accounts named array property %j", key => {
  const source = Object.assign([], {[key]: "x".repeat(100)});
  const budget = new Budget();
  const copied = wrapCallerInjectedBindings({value: source}, {budget});
  const size = 102 + key.length;
  expect(copied.value).toHaveProperty([key], "x".repeat(100));
  expect(measureSandboxData([copied.value])).toBe(size);
  expect(budget.currentDataSize).toBe(size);
  expect(() => wrapCallerInjectedBindings({value: source}, {budget: new Budget({dataSize: size - 1})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
});

it("accounts named properties on arrays returned by a host function", async () => {
  const budget = new Budget();
  const copied = wrapCallerInjectedBindings({read: () => Object.assign([], {payload: "x".repeat(100)})}, {budget});
  if (!isSandboxClosure(copied.read)) throw new Error("Missing host function");
  const before = budget.currentDataSize;
  const value = await copied.read.call([], {stack: []});
  expect(value).toHaveProperty("payload", "x".repeat(100));
  expect(budget.currentDataSize - before).toBe(109);
});

it.each([{name: "deepCopyToSandbox", copy: deepCopyToSandbox}, {name: "cloneSandboxValue", copy: cloneSandboxValue}])("accounts named array properties through $name", ({copy}) => {
  const value = wrapCallerInjectedBindings({value: Object.assign([7], {payload: "x".repeat(100)})}, {budget: new Budget()}).value;
  const size = measureSandboxData([value]);
  expect(measureSandboxData([copy([7])])).toBe(2);
  expect(size).toBe(112);
  expect(measureSandboxData([copy(value)])).toBe(size);
  Reflect.deleteProperty(value as object, "payload");
  expect(measureSandboxData([wrapCallerInjectedBindings({value}, {budget: new Budget()}).value])).toBe(measureSandboxData([value]));
  expect(measureSandboxData([copy(value)])).toBe(measureSandboxData([value]));
});

it.each(["retained", "deleted", "legacy"])("preserves named array accounting across repeated restore (%s)", kind => {
  const source = "{}";
  const ast = parseModule(source);
  let value = wrapCallerInjectedBindings({value: Object.assign([7], {payload: "x".repeat(100)})}, {budget: new Budget()}).value;
  if (kind === "deleted") Reflect.deleteProperty(value as object, "payload");
  if (kind === "legacy") value = Object.assign([7], {payload: "x".repeat(100)});
  const size = kind === "deleted" ? 4 : 112;
  for (let cycle = 0; cycle < 2; cycle++) {
    const snapshot = serialize({source, currentAstNodeId: ast.body[0].nodeId!,
      scopeChain: [{id: "external", bindings: {value}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const restored = restore(JSON.parse(JSON.stringify(snapshot)), {source}).currentScope.lookup("value");
    if (!restored.found) throw new Error("Missing restored array");
    value = restored.value;
    expect(measureSandboxData([value])).toBe(size);
  }
});

it("preserves named array properties and cycles across a checkpoint", async () => {
  const data = Object.assign([7], {payload: {n: 9}});
  Object.assign(data, {self: data});
  const source = "await wait(); return [data[0],data.payload.n,data.self===data]";
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {finish = resolve;});
  const execution = run(source, {bindings: {data, wait: declareHostOperation(() => pending, "re-issue")}});
  const checkpoint = JSON.parse(await dump(execution));
  finish();
  await expect(execution).resolves.toMatchObject({ok: true, returnValue: [7, 9, true]});
  await expect(run(source, {snapshot: checkpoint, bindings: {wait: declareHostOperation(() => undefined, "re-issue")}}))
    .resolves.toMatchObject({ok: true, returnValue: [7, 9, true]});
});

it.each([false, true])("preserves recorded callback array accounting (deleted=%s)", deleted => {
  const data = Object.assign([7], {payload: "x".repeat(100)});
  Object.assign(data, {self: data});
  const value = wrapCallerInjectedBindings({data}, {budget: new Budget()}).data;
  if (deleted) {
    Reflect.deleteProperty(value as object, "payload");
    Reflect.deleteProperty(value as object, "self");
  }
  const restored = decodeReplayData(JSON.parse(JSON.stringify(encodeReplayData(value))));
  expect(measureSandboxData([restored])).toBe(measureSandboxData([value]));
  expect(measureSandboxData([decodeReplayData(encodeReplayData([7]))])).toBe(2);
});
