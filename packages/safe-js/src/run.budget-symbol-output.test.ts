import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {receiver: "Symbol()", expected: "Symbol()"},
  {receiver: "Symbol('a')", expected: "Symbol(a)"},
  {receiver: "Symbol.for('a')", expected: "Symbol(a)"},
  {receiver: "Symbol.iterator", expected: "Symbol(Symbol.iterator)"},
  {receiver: "Object(Symbol('a'))", expected: "Symbol(a)"},
  {receiver: "Symbol('a')", expected: "Symbol(a)", expression: "Reflect.apply(Symbol.prototype.toString,target.x,[args++])"},
  {receiver: "Symbol('a')", expected: "Symbol(a)", expression: "String(Symbol.prototype.toString.call(target.x,args++))"}
])("retains Symbol formatting for $receiver $expression", async ({receiver, expected, expression = "target.x.toString(args++)"}) => {
  const source = `effect();const s=${receiver},alias=s;let reads=0,args=0;
    const target={get x(){reads++;return s}};const text=${expression};return [text,reads,args,s===alias];`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 3})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: [expected, 1, 1, true]});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves Symbol formatter brands and ignores argument conversions", async () => {
  expect(await run(`const s=Symbol('a'),box=Object(s),bad={toString(){throw 1},valueOf(){throw 2}};
    box.toString=()=>{throw 3};box.valueOf=()=>{throw 4};
    const result=[Symbol.prototype.toString.call(box,bad)];
    for(const value of [undefined,null,0,'a',{},new Proxy(box,{})]){
      try{Symbol.prototype.toString.call(value);result.push(false)}catch(e){result.push(e instanceof TypeError)}
    }return result;`)).toMatchObject({ok: true, returnValue: ["Symbol(a)", true, true, true, true, true, true]});
});

it.each(["type", "text", "phase", "key"])("rejects invalid Symbol output %s state", async field => {
  const source = "return Symbol().toString();";
  const task = run(source, {budget: new Budget({stringLength: 3})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Symbol.toString");
  expect(frame).toBeDefined();
  if (field === "type" || field === "text") snapshot.heap[frame.state.id].entries.text = field === "type" ? 1 : "invalid";
  else if (field === "phase") frame.phase = "read";
  else frame.key = "unexpected";
  await expect(run(source, {snapshot})).rejects.toThrow("Invalid Symbol formatting output");
});
