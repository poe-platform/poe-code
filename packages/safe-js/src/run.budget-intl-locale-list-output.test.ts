import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each(["getCanonicalLocales", "Collator", "DateTimeFormat", "DisplayNames", "DurationFormat", "ListFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "Segmenter"])(
  "retains the completed %s locale list after array admission fails", async name => {
    const effect = vi.fn();
    const source = `effect();let reads=0,calls=0,options=0;
      const locales={length:3,${["en", "fr", "de"].map((tag, index) => `get ${index}(){reads++;return {toString(){calls++;return '${tag}'}}}`).join(",")}};
      const matcher={get localeMatcher(){options++;return 'lookup'}};await 0;
      const result=${name === "getCanonicalLocales" ? "Intl.getCanonicalLocales(locales)" : `Intl.${name}.supportedLocalesOf(locales,matcher)`};
      return [result,reads,calls,options,Object.getPrototypeOf(result)===Array.prototype];`;
    const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial));
    const expected = await initial;
    expect(expected).toMatchObject({ok: true, returnValue: [["en", "fr", "de"], 3, 3, name === "getCanonicalLocales" ? 0 : 1, true]});
    const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({arrayLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "arrayLength"});
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    await expect(run(source, {snapshot, bindings: {effect}, budget: new Budget({arrayLength: 2})}))
      .rejects.toMatchObject({name: "SnapshotValidationError"});
    for (let cycle = 0; cycle < 2; cycle++) {
      const retry = run(source, {snapshot, bindings: {effect}, budget: new Budget({arrayLength: 10, stringLength: 1})});
      await expect(retry).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(effect).toHaveBeenCalledOnce();
  }
);

it.each(["getCanonicalLocales", "NumberFormat"].flatMap(name => ["result", "missing", "phase"].map(field => ({name, field}))))(
  "rejects invalid $name locale-list output $field", async ({name, field}) => {
    const source = `const locales={length:3,0:'en',1:'fr',2:'de'};await 0;
      return ${name === "getCanonicalLocales" ? "Intl.getCanonicalLocales" : "Intl.NumberFormat.supportedLocalesOf"}(locales);`;
    const initial = run(source), before = JSON.parse(await dump(initial));
    await initial;
    const task = run(source, {snapshot: before, budget: new Budget({arrayLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "arrayLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node => node.kind === "reflection-frame" &&
      node.operation === (name === "getCanonicalLocales" ? "Intl.getCanonicalLocales" : "Intl.NumberFormat.supportedLocalesOf"));
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "missing") delete state.result;
    else state.phase = "convert";
    await expect(run(source, {snapshot})).rejects.toMatchObject({name: "SnapshotValidationError"});
  }
);

it.each(["Intl.getCanonicalLocales", "Intl.NumberFormat.supportedLocalesOf"])("retains %s output inside an indirect String conversion", async method => {
  const effect = vi.fn();
  const source = `effect();let calls=0;const locales={length:3,0:'en',1:'fr',2:'de'};await 0;
    return [String({toString(){calls++;return ${method}.call(null,locales).join(',')}}),calls];`;
  const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial));
  await initial;
  const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({arrayLength: 2})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: ["en,fr,de", 1]});
  expect(effect).toHaveBeenCalledOnce();
});
