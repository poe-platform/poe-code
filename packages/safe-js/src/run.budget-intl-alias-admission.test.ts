import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {name: "getCanonicalLocales", setup: "", expression: "Intl.getCanonicalLocales(locales)"},
  ...["Collator", "DateTimeFormat", "DisplayNames", "DurationFormat", "ListFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "Segmenter"]
    .flatMap(name => [
      {name: `${name} constructor`, setup: "", expression: `new Intl.${name}(locales,options).resolvedOptions()`},
      {name: `${name} supportedLocalesOf`, setup: "", expression: `Intl.${name}.supportedLocalesOf(locales,options)`}
    ]),
  {name: "Number", setup: "", expression: "(1).toLocaleString(locales,options)"},
  {name: "BigInt", setup: "", expression: "(1n).toLocaleString(locales,options)"},
  {name: "Date", setup: "const date=new Date(0);", expression: "date.toLocaleString(locales,options)"},
  {name: "String case", setup: "", expression: "'a'.toLocaleUpperCase(locales)"},
  {name: "String compare", setup: "", expression: "'a'.localeCompare('b',locales,options)"},
  {name: "Temporal date", setup: "const date=new Temporal.PlainDate(1970,1,1);", expression: "date.toLocaleString(locales,options)"},
  {name: "Temporal duration", setup: "const duration=new Temporal.Duration(0,0,0,0,1);", expression: "duration.toLocaleString(locales,options)"}
])("retains a completed canonical locale before $name admission", async ({name, setup, expression}) => {
  const effect = vi.fn();
  const source = `effect();let reads=0,calls=0,optionReads=0;
    const options={get localeMatcher(){optionReads++;return 'lookup'},${name.startsWith("DisplayNames") ? "type:'language'," : ""}timeZone:'UTC'};
    const locales={length:1,get 0(){reads++;return {toString(){calls++;return 'sh'}}}};${setup}await 0;
    const result=${expression};return [result,reads,calls,optionReads];`;
  const initial = run(source, {bindings: {effect}});
  let snapshot = JSON.parse(await dump(initial));
  const expected = await initial;
  expect(expected.ok).toBe(true);
  expect((expected.returnValue as unknown[]).slice(1, 3)).toEqual([1, 1]);
  if (name === "getCanonicalLocales") expect((expected.returnValue as unknown[])[0]).toEqual(["sr-Latn"]);
  for (let cycle = 0; cycle < 2; cycle++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    expect(Object.values(snapshot.heap as Record<string, any>).some(node => node.kind === "object" &&
      node.entries.canonical === "sr-Latn" && node.entries.phase === "scan")).toBe(true);
  }
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: expected.returnValue});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([false, true])("preserves earlier locales and duplicate elimination (nested=%s)", async nested => {
  const effect = vi.fn();
  const source = `effect();const log=[];let calls=0;
    const locales={length:3,get 0(){log.push(0);return 'en'},get 1(){log.push(1);return 'sh'},get 2(){log.push(2);return 'sr-Latn'}};
    await 0;const result=${nested ? "String({toString(){calls++;return Intl.getCanonicalLocales(locales).join(',')}})" : "Intl.getCanonicalLocales(locales)"};return [result,log,calls];`;
  const initial = run(source, {bindings: {effect}});
  let snapshot = JSON.parse(await dump(initial));
  await initial;
  for (let cycle = 0; cycle < 2; cycle++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true,
      returnValue: [nested ? "en,sr-Latn" : ["en", "sr-Latn"], [0, 1, 2], nested ? 1 : 0]});
  expect(effect).toHaveBeenCalledOnce();
});
