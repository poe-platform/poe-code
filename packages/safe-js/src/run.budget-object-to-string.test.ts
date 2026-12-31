import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "ordinary object", target: '{}', expected: "[object Object]", reads: 0},
  {name: "null", target: 'null', expected: "[object Null]", reads: 0},
  {name: "undefined", target: 'undefined', expected: "[object Undefined]", reads: 0},
  {name: "number", target: '7', expected: "[object Number]", reads: 0},
  {name: "boolean", target: 'true', expected: "[object Boolean]", reads: 0},
  {name: "symbol", target: 'Symbol("x")', expected: "[object Symbol]", reads: 0},
  {name: "tag getter", target: '{get [Symbol.toStringTag](){reads++;return "abcdefghij"}}', expected: "[object abcdefghij]", reads: 1},
  {name: "non-string tag", target: '{get [Symbol.toStringTag](){reads++;return {toString(){throw 42}}}}', expected: "[object Object]", reads: 1},
  {name: "proxy tag", target: 'new Proxy([], {get(t,k){reads++;return "abcdefghij"}})', expected: "[object abcdefghij]", reads: 1},
  {name: "revoked after tag", target: '(()=>{const pair=Proxy.revocable([], {get(){reads++;pair.revoke();return "abcdefghij"}});return pair.proxy})()', expected: "[object abcdefghij]", reads: 1},
  {name: "nested formatter", target: '{get [Symbol.toStringTag](){reads++;return Object.prototype.toString.call(null)}}', expected: "[object [object Null]]", reads: 1}
])("retains Object.toString $name across repeated string-budget failures", async ({name, target, expected, reads}) => {
  const source = `effect();let reads=0;const text=Object.prototype.toString.call(${target});return [text,reads];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, reads]});
  expect(effect).toHaveBeenCalledOnce();
  if (name === "tag getter") {
    const frame = Object.values(snapshot!.heap as Record<string, any>).find(node =>
      node.kind === "native-string-frame" && node.method === "object-to-string");
    frame.text = 42;
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid native conversion frame");
  }
});

it.each([
  {name: "boxed primitive", target: '7', expected: "[object Number]", reads: 0},
  {name: "inherited tag", target: 'Object.create(Object.create({get [Symbol.toStringTag](){reads++;return "Custom"}}))', expected: "[object Custom]", reads: 1},
  {name: "nested proxy array", target: 'new Proxy(new Proxy(new Proxy([],{}),{}),{})', expected: "[object Array]", reads: 0}
])("retains Object.toString $name across one-step slices", async ({name, target, expected, reads}) => {
  const source = `let reads=0;const target=${target};await 0;return [Object.prototype.toString.call(target),reads];`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  let checkedProbe = false;
  expect(await initial).toMatchObject({ok: true, returnValue: [expected, reads]});
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    if (name === "inherited tag" && !checkedProbe) {
      const corrupted = structuredClone(snapshot);
      const heap = corrupted.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "native-string-frame" && node.method === "object-to-string" && node.phase === "probe");
      if (frame?.property !== undefined) {
        heap[frame.property.id].entries.depth = -1;
        await expect(run(source, {snapshot: corrupted})).rejects.toMatchObject({name: "SnapshotValidationError", code: "invalidValue"});
        checkedProbe = true;
      }
    }
  }
  if (name === "inherited tag") expect(checkedProbe).toBe(true);
  expect(result).toMatchObject({ok: true, returnValue: [expected, reads]});
});
