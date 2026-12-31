import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "native output", target: '/abcdefghij/', expected: "/abcdefghij/", reads: 0, calls: 0},
  {name: "joined output", target: '{get source(){reads++;return {toString(){calls++;return "abcdefghij"}}},get flags(){reads++;return {toString(){calls++;return "g"}}}}', expected: "/abcdefghij/g", reads: 2, calls: 2},
  {name: "ordinary source", target: '{get source(){reads++;return {toString(){calls++;return 1e20}}},get flags(){reads++;return "g"}}', expected: "/100000000000000000000/g", reads: 2, calls: 1},
  {name: "exotic source", target: '{get source(){reads++;return {[Symbol.toPrimitive](){calls++;return 1e20}}},get flags(){reads++;return "g"}}', expected: "/100000000000000000000/g", reads: 2, calls: 1},
  {name: "ordinary flags", target: '{get source(){reads++;return "a"},get flags(){reads++;return {toString(){calls++;return 1e20}}}}', expected: "/a/100000000000000000000", reads: 2, calls: 1},
  {name: "exotic flags", target: '{get source(){reads++;return "a"},get flags(){reads++;return {[Symbol.toPrimitive](){calls++;return 1e20}}}}', expected: "/a/100000000000000000000", reads: 2, calls: 1},
  {name: "undefined properties", target: '{}', expected: "/undefined/undefined", reads: 0, calls: 0},
  {name: "nested formatter", target: '{get source(){reads++;return RegExp.prototype.toString.call({source:1e20,flags:"i"})},get flags(){reads++;return "g"}}', expected: "//100000000000000000000/i/g", reads: 2, calls: 0}
])("retains RegExp.toString $name across repeated string-budget failures", async ({name, target, expected, reads, calls}) => {
  const source = `effect();let reads=0,calls=0;const text=RegExp.prototype.toString.call(${target});return [text,reads,calls];`;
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
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, reads, calls]});
  expect(effect).toHaveBeenCalledOnce();
  if (name === "ordinary source" || name === "ordinary flags") {
    const frame = Object.values(snapshot!.heap as Record<string, any>).find(node =>
      node.kind === "native-string-frame" && node.method === "regexp-to-string");
    frame.value = 42;
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid saved RegExp text");
  }
});
