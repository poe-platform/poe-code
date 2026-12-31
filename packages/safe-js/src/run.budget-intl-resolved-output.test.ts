import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each(["Collator", "DateTimeFormat", "DisplayNames", "DurationFormat", "ListFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "Segmenter"])(
  "retains Intl.%s.resolvedOptions across string admission failures", async name => {
    const effect = vi.fn();
    const source = `effect();let options=0,reads=0,args=0;
      const formatter=new Intl.${name}('en',{get localeMatcher(){options++;return 'lookup'},${name === "DisplayNames" ? "type:'language'" : name === "DateTimeFormat" ? "timeZone:'UTC'" : ""}});
      const target={get value(){reads++;return formatter}};await 0;
      const result=target.value.resolvedOptions(args++);
      const another=formatter.resolvedOptions();
      return [result,options,reads,args,Object.getPrototypeOf(result)===Object.prototype,result!==another${name === "PluralRules" ? " && result.pluralCategories!==another.pluralCategories && Object.getPrototypeOf(result.pluralCategories)===Array.prototype" : ""}];`;
    const initial = run(source, {bindings: {effect}});
    let snapshot = JSON.parse(await dump(initial));
    const expected = await initial;
    expect(expected.ok).toBe(true);
    expect((expected.returnValue as unknown[]).slice(1)).toEqual([1, 1, 1, true, true]);
    for (let cycle = 0; cycle < 3; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 2})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(effect).toHaveBeenCalledOnce();
  }
);

it.each(["Collator", "DateTimeFormat", "DisplayNames", "DurationFormat", "ListFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "Segmenter"]
  .flatMap(name => ["result", "missing", "phase"].map(field => ({name, field}))))(
  "rejects invalid Intl.$name resolved output $field", async ({name, field}) => {
    const source = `const formatter=new Intl.${name}('en',${name === "DisplayNames" ? "{type:'language'}" : name === "DateTimeFormat" ? "{timeZone:'UTC'}" : "{}"});await 0;return formatter.resolvedOptions();`;
    const initial = run(source), before = JSON.parse(await dump(initial));
    await initial;
    const task = run(source, {snapshot: before, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.${name}.resolvedOptions`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "missing") delete state.result;
    else frame.phase = "read";
    await expect(run(source, {snapshot})).rejects.toMatchObject({name: "SnapshotValidationError"});
  }
);

it("retains resolved options through an indirect call inside String conversion", async () => {
  const effect = vi.fn();
  const source = `effect();const f=new Intl.NumberFormat('en');let calls=0,args=0;await 0;
    return [String({toString(){calls++;return f.resolvedOptions.call(f,args++).style}}),calls,args];`;
  const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial));
  await initial;
  const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({stringLength: 2})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true, returnValue: ["decimal", 1, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains PluralRules categories after array admission fails", async () => {
  const source = "const f=new Intl.PluralRules('en');await 0;return f.resolvedOptions().pluralCategories;";
  const initial = run(source), before = JSON.parse(await dump(initial));
  await initial;
  const task = run(source, {snapshot: before, budget: new Budget({arrayLength: 1})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  await expect(run(source, {snapshot, budget: new Budget({arrayLength: 1})})).rejects.toMatchObject({name: "SnapshotValidationError"});
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot)})).toMatchObject({ok: true, returnValue: ["one", "other"]});
});
