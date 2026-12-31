import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  "Date(args++)", "Date.call(null,args++)", "Date.bind(null)(args++)",
  "Reflect.apply(Date,null,[args++])", "new Proxy(Date,{})(args++)", "String(Date(args++))"
])("retains the completed clock read and Date call output: %s", async expression => {
  const source = `effect();let args=0;const text=${expression};return [text,args]`;
  const expected = await run(source, {bindings: {effect() {}}, clock: {now: () => 0, snapshot: () => undefined}});
  expect(expected.ok).toBe(true);
  const effect = vi.fn(), now = vi.fn(() => 0);
  const clock = {now, snapshot: () => undefined};
  const task = run(source, {bindings: {effect}, clock, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  expect(now).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  now.mockReturnValue(10000);
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}, clock}))
      .toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
  expect(now).toHaveBeenCalledOnce();
  expect(effect).toHaveBeenCalledOnce();
});

it("ignores Date call receiver and argument coercions", async () => {
  const now = vi.fn(() => 0);
  expect(await run(`const bad={toString(){throw 1},valueOf(){throw 2}};
    return Date.call(bad,bad)===Date();`, {clock: {now, snapshot: () => undefined}})).toMatchObject({ok: true, returnValue: true});
  expect(now).toHaveBeenCalledTimes(2);
});

it.each(["text", "phase", "key"])("rejects invalid Date call output %s state", async field => {
  const source = "return Date()", clock = {now: vi.fn(() => 0), snapshot: () => undefined};
  const task = run(source, {clock, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const heap = snapshot.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Date.create");
  if (field === "text") heap[frame.state.id].entries.text = 1;
  else if (field === "phase") frame.phase = "read";
  else frame.key = "unexpected";
  await expect(run(source, {snapshot, clock})).rejects.toThrow("Invalid Date");
  expect(clock.now).toHaveBeenCalledOnce();
});
