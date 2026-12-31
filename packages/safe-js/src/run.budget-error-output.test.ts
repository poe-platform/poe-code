import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "joined output", object: '{get name(){reads++;return {toString(){calls++;return "X"}}},get message(){reads++;return {toString(){calls++;return "0123456789"}}}}', expected: "X: 0123456789", reads: 2, calls: 2},
  {name: "ordinary name", object: '{get name(){reads++;return {toString(){calls++;return 1e20}}},get message(){reads++;return "x"}}', expected: "100000000000000000000: x", reads: 2, calls: 1},
  {name: "exotic name", object: '{get name(){reads++;return {[Symbol.toPrimitive](){calls++;return 1e20}}},get message(){reads++;return "x"}}', expected: "100000000000000000000: x", reads: 2, calls: 1},
  {name: "ordinary message", object: '{get name(){reads++;return "X"},get message(){reads++;return {toString(){calls++;return 1e20}}}}', expected: "X: 100000000000000000000", reads: 2, calls: 1},
  {name: "exotic message", object: '{get name(){reads++;return "X"},get message(){reads++;return {[Symbol.toPrimitive](){calls++;return 1e20}}}}', expected: "X: 100000000000000000000", reads: 2, calls: 1},
  {name: "numeric name", object: '{name:1e20,message:"x"}', expected: "100000000000000000000: x", reads: 0, calls: 0},
  {name: "numeric message", object: '{name:"X",message:1e20}', expected: "X: 100000000000000000000", reads: 0, calls: 0},
  {name: "inherited name", object: '{__proto__:TypeError.prototype,message:"0123456789"}', expected: "TypeError: 0123456789", reads: 0, calls: 0}
])("retains Error.toString $name across repeated string-budget failures", async ({object, expected, reads, calls}) => {
  const source = `effect();let reads=0,calls=0;const text=Error.prototype.toString.call(${object});return [text,reads,calls];`;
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
  const heap = snapshot!.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Error.toString");
  heap[frame.state.id].entries.value = 42;
  await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid saved Error text");
});

it("reads the message before checking output space for the default Error name", async () => {
  expect(await run("try { return Error.prototype.toString.call({get message(){throw 42;}}); } catch (error) { return error; }", {
    budget: new Budget({stringLength: 2})
  })).toMatchObject({ok: true, returnValue: 42});
});
