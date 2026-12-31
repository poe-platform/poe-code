import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {dateMethods} from "./interp/date.js";

it.each([
  {method: "toISOString"},
  {method: "toUTCString"},
  {method: "toUTCString", expression: "target.x.toGMTString(args++)"},
  {method: "toDateString"},
  {method: "toTimeString"},
  {method: "toString"},
  {method: "toISOString", expression: "Date.prototype.toISOString.call(target.x,args++)"},
  {method: "toISOString", expression: "target.x.toJSON(args++)"},
  {method: "toString", expression: "String(target.x,args++)"},
  {method: "toUTCString", time: "NaN"}
])("retains completed Date formatting $method $expression $time", async ({method, expression = `target.x.${method}(args++)`, time = "0"}) => {
  const source = `effect();let reads=0,args=0;const d=new Date(${time});
    const target={get x(){reads++;return d}};const text=${expression};return [text,reads,args];`;
  const expected = await run(source, {bindings: {effect() {}}});
  expect(expected.ok).toBe(true);
  const effect = vi.fn();
  const invoke = vi.spyOn(dateMethods.get(method)!, "invoke");
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(invoke).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    for (let cycle = 0; cycle < 2; cycle++) {
      const result = await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}});
      expect(result).toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
    }
    expect(invoke).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {invoke.mockRestore();}
});

it("preserves Date formatter receiver errors and ignored arguments", async () => {
  expect(await run(`const d=new Date(0), bad={valueOf(){throw 1},toString(){throw 2}};
    const result=[d.toISOString(bad),d.toUTCString(bad),d.toGMTString===d.toUTCString];
    for(const value of [0,{},new Proxy(d,{})]){
      try{Date.prototype.toISOString.call(value);result.push(false)}catch(e){result.push(e instanceof TypeError)}
    }
    try{new Date(NaN).toISOString()}catch(e){result.push(e instanceof RangeError)}
    return result;`)).toMatchObject({ok: true, returnValue: ["1970-01-01T00:00:00.000Z", "Thu, 01 Jan 1970 00:00:00 GMT", true, true, true, true, true]});
});

it.each(["text", "phase", "key"])("rejects invalid Date output %s state", async field => {
  const source = "return new Date(0).toISOString();";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Date.toISOString");
  expect(frame).toBeDefined();
  if (field === "text") snapshot.heap[frame.state.id].entries.text = 1;
  else if (field === "phase") frame.phase = "read";
  else frame.key = "unexpected";
  await expect(run(source, {snapshot})).rejects.toThrow("Invalid Date formatting output");
});
