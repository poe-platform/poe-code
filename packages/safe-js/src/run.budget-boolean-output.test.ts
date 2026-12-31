import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "true", receiver: "true", expected: "true"},
  {name: "false", receiver: "false", expected: "false"},
  {name: "boxed true", receiver: "new Boolean(true)", expected: "true"},
  {name: "boxed false", receiver: "new Boolean(false)", expected: "false"},
  {name: "borrowed call", receiver: "false", expected: "false", expression: "Boolean.prototype.toString.call(target.x,args++)"},
  {name: "reflective call", receiver: "true", expected: "true", expression: "Reflect.apply(Boolean.prototype.toString,target.x,[args++])"},
  {name: "nested String conversion", receiver: "new Boolean(false)", expected: "false", expression: "String(target.x,args++)"}
])("retains Boolean.toString $name across repeated string-budget failures", async ({receiver, expected, expression = "target.x.toString(args++)"}) => {
  const source = `effect();let reads=0,args=0;const target={get x(){reads++;return ${receiver}}};
    const text=${expression};return [text,reads,args];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 3})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, 1, 1]});
  expect(effect).toHaveBeenCalledOnce();
  if (receiver === "false") {
    const heap = snapshot!.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Boolean.toString");
    heap[frame.state.id].entries.text = "invalid";
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid Boolean formatting output");
  }
});

it("keeps Boolean.toString receiver validation and ignores coercion hooks", async () => {
  expect(await run(`const box=new Boolean(false);box.toString=()=>{throw 1};box.valueOf=()=>{throw 2};
    const result=[Boolean.prototype.toString.call(box)];
    for(const value of [0,"false",{},new Proxy(box,{})]){
      try{Boolean.prototype.toString.call(value);result.push(false)}catch(e){result.push(e instanceof TypeError)}
    }return result;`)).toMatchObject({ok: true, returnValue: ["false", true, true, true, true]});
});
