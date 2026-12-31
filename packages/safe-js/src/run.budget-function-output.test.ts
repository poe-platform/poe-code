import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import * as functionStrings from "./interp/function-string.js";

it.each([
  {receiver: "function f (x) { /* keep */ return x; }"},
  {receiver: "(x) => x + 1"},
  {receiver: "async function f(){return 1}"},
  {receiver: "function* f(){yield 1}"},
  {receiver: "async function* f(){yield 1}"},
  {receiver: "class C { m(){} }"},
  {receiver: "({m (x) { return x; }}).m", expected: "m (x) { return x; }"},
  {receiver: "(function f(){}).bind(null)", expected: "function () { [native code] }"},
  {receiver: "Math.abs", expected: "function abs() { [native code] }"},
  {receiver: "new Proxy(()=>1,{})", expected: "function () { [native code] }"},
  {receiver: "function f(){return 1}", expression: "Reflect.apply(Function.prototype.toString,target.x,[args++])"},
  {receiver: "function f(){return 1}", expression: "String((args++,target.x))"},
  {receiver: "function f(){return 1}", expression: "`${(args++,target.x)}`"}
])("retains function output for $receiver $expression", async ({receiver, expected = receiver, expression = "target.x.toString(args++)"}) => {
  const source = `effect();const f=${receiver};let reads=0,args=0;
    const target={get x(){reads++;return f}};const text=${expression};return [text,reads,args];`;
  const effect = vi.fn();
  const formatter = vi.spyOn(functionStrings, "functionString");
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(formatter).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [expected, 1, 1]});
    expect(effect).toHaveBeenCalledOnce();
    expect(formatter).toHaveBeenCalledOnce();
  } finally {formatter.mockRestore();}
});

it("formats a revoked callable without inspecting properties or coercing arguments", async () => {
  const source = `const pair=Proxy.revocable(()=>1,{get(){throw 1}});pair.revoke();effect();
    return Function.prototype.toString.call(pair.proxy,{toString(){throw 2},valueOf(){throw 3}});`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}}))
    .toMatchObject({ok: true, returnValue: "function () { [native code] }"});
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["text", "phase", "key"])("rejects invalid Function output %s state", async field => {
  const source = "return (()=>1234567).toString();";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Function.toString");
  expect(frame).toBeDefined();
  if (field === "text") snapshot.heap[frame.state.id].entries.text = 1;
  else if (field === "phase") frame.phase = "read";
  else frame.key = "unexpected";
  await expect(run(source, {snapshot})).rejects.toThrow("Invalid Function formatting output");
});
