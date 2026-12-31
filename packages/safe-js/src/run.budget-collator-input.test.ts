import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {input: "1e20", calls: 0},
  {input: "100000000000000000000n", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
].flatMap(test => [0, 1].map(index => ({...test, index}))))(
  "retains Collator input $index conversion for $input", async ({input, calls, index}) => {
    const other = "{toString(){others++;return '0'}}";
    const source = `effect();const compare=new Intl.Collator('en').compare;let calls=0,others=0,reads=0,args=0;
      const target={get value(){reads++;return ${input}}};
      const order=compare(${index === 0 ? `target.value,${other}` : `${other},target.value`},args++);
      return [Math.sign(order),reads,calls,others,args];`;
    const effect = vi.fn();
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(Object.values(snapshot.heap as Record<string, any>).some(node =>
      node.kind === "reflection-frame" && node.operation === "Intl.Collator.compare")).toBe(true);
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [index === 0 ? 1 : -1, 1, calls, 1, 1]});
    expect(effect).toHaveBeenCalledOnce();
  }
);

it.each(["Symbol()", "{toString(){throw reason}}"])("preserves a later abrupt conversion: %s", async second => {
  const source = `const compare=new Intl.Collator('en').compare;const reason={};let calls=0;
    try{compare({toString(){calls++;return 1e20}},${second})}
    catch(e){return [calls,${second === "Symbol()" ? "e instanceof TypeError" : "e===reason"}]}`;
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: structuredClone(snapshot)})).toMatchObject({ok: true, returnValue: [1, true]});
});

it.each([0, 1].flatMap(index => ["value", "index", "cursor", "conversion", "length", "frame"].map(field => ({index, field}))))(
  "rejects invalid Collator input $index admission $field", async ({index, field}) => {
    const source = `return new Intl.Collator('en').compare(${index === 0 ? "1e20,'0'" : "'0',1e20"});`;
    const task = run(source, {budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node => node.kind === "reflection-frame" && node.operation === "Intl.Collator.compare");
    const state = snapshot.heap[frame.state.id].entries;
    const values = snapshot.heap[state.values.id].items;
    if (field === "value") values[index] = 1;
    else if (field === "index") state.index = 3;
    else if (field === "cursor") state.cursor = 1;
    else if (field === "conversion") frame.conversion = {phase: "exotic-get", index: 0, hook: {kind: "undefined"}};
    else if (field === "length") values.push("0");
    else frame.phase = "read";
    await expect(run(source, {snapshot})).rejects.toThrow("Invalid Collator comparison");
  }
);
