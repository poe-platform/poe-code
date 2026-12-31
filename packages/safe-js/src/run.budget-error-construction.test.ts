import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import * as errorShape from "./error/shape.js";

const constructors = ["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError", "SuppressedError"];

it.each(constructors.flatMap(name => ["message", "stack"].map(limit => ({name, limit}))))(
  "retains $name construction at the $limit string limit", async ({name, limit}) => {
    const message = limit === "message" ? "1e20" : "'abcdefghijklmnop'";
    const args = name === "AggregateError" ? "values,msg,options" : name === "SuppressedError" ? "7,3,msg" : "msg,options";
    const source = `effect();let converts=0,causes=0,iterates=0;
      const msg={toString(){converts++;return ${message}}},options={get cause(){causes++;return 7}};
      const values={*[Symbol.iterator](){iterates++;yield 3}};
      const e=new ${name}(${args});
      return [e.name,e.message,e.stack,converts,causes,iterates,e instanceof ${name},e instanceof Error,e.cause,e.errors?.[0],e.error,e.suppressed];`;
    const expected = await run(source, {bindings: {effect() {}}});
    expect(expected).toMatchObject({ok: true, returnValue: [name, limit === "message" ? "100000000000000000000" : "abcdefghijklmnop",
      expect.any(String), 1, name === "SuppressedError" ? 0 : 1, name === "AggregateError" ? 1 : 0, true, true,
      name === "SuppressedError" ? undefined : 7, name === "AggregateError" ? 3 : undefined,
      name === "SuppressedError" ? 7 : undefined, name === "SuppressedError" ? 3 : undefined]});
    const effect = vi.fn();
    const formatter = vi.spyOn(errorShape, "formatErrorStack");
    try {
      const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 16})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      for (let cycle = 0; cycle < 2; cycle++)
        expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
          .toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
      expect(effect).toHaveBeenCalledOnce();
      expect(formatter).toHaveBeenCalledTimes(limit === "stack" ? 1 : 2);
    } finally {formatter.mockRestore();}
  }
);

it("retains an absent message when the intrinsic Error name exceeds the limit", async () => {
  const source = "effect();const e=new Error();return [e.name,Object.hasOwn(e,'message'),e.stack]";
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 3})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: ["Error", false, expect.stringContaining("Error")]});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains the selected prototype and exotic message conversion", async () => {
  const source = `effect();let reads=0,converts=0;const proto={};
    const target=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){reads++;return proto}return Reflect.get(t,k,r)}});
    const msg={[Symbol.toPrimitive](hint){converts++;if(hint!=='string')throw 1;return 1e20}};
    const e=Reflect.construct(TypeError,[msg],target);
    return [Object.getPrototypeOf(e)===proto,Error.isError(e),e.message,reads,converts];`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 16})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: [true, true, "100000000000000000000", 1, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["stack", "text"])("rejects non-string Error construction %s", async field => {
  const source = "return Error('abcdefghijklmnop');";
  const task = run(source, {budget: new Budget({stringLength: 16})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Error.create");
  const state = snapshot.heap[frame.state.id].entries;
  expect(state.phase).toBe("create");
  state[field] = 1;
  await expect(run(source, {snapshot})).rejects.toThrow(field === "stack" ? "Invalid Error stack" : "Invalid Error message");
});
