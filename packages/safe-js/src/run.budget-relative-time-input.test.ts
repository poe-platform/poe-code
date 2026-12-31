import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {input: "1e20", calls: 0},
  {input: "100000000000000000000n", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
].flatMap(test => ["format", "formatToParts"].map(method => ({...test, method}))))(
  "retains RelativeTimeFormat.$method input conversion for $input", async ({input, calls, method}) => {
    const source = `effect();const formatter=new Intl.RelativeTimeFormat('en');let calls=0,numbers=0,reads=0,args=0;
      const target={get unit(){reads++;return ${input}}};
      try{formatter.${method}({valueOf(){numbers++;return 1}},target.unit,args++)}
      catch(e){return [e.name,numbers,reads,calls,args]}`;
    const effect = vi.fn();
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(Object.values(snapshot.heap as Record<string, any>).some(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.RelativeTimeFormat.${method}`)).toBe(true);
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: ["RangeError", 1, 1, calls, 1]});
    expect(effect).toHaveBeenCalledOnce();
  }
);

it.each(["format", "formatToParts"])("retains RelativeTimeFormat.%s default unit", async method => {
  const source = `let calls=0;const formatter=new Intl.RelativeTimeFormat('en');
    try{formatter.${method}({valueOf(){calls++;return 1}})}catch(e){return [e.name,calls]}`;
  const task = run(source, {budget: new Budget({stringLength: 8})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: ["RangeError", 1]});
});

it.each(["format", "formatToParts"].flatMap(method => ["unit", "value", "index", "phase", "frame"].map(field => ({method, field}))))(
  "rejects invalid RelativeTimeFormat.$method admission $field", async ({method, field}) => {
    const source = `return new Intl.RelativeTimeFormat('en').${method}(1,1e20);`;
    const task = run(source, {budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node => node.kind === "reflection-frame" && node.operation === `Intl.RelativeTimeFormat.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "unit") state.unit = 1;
    else if (field === "value") delete state.value;
    else if (field === "index") state.index = 1;
    else if (field === "phase") state.phase = "unit";
    else frame.phase = "read";
    await expect(run(source, {snapshot})).rejects.toThrow("Invalid relative time");
  }
);
