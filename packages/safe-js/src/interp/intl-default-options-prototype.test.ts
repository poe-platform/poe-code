import {expect, it} from "vitest";
import {run} from "../run.js";
import {dump} from "../dump.js";

const constructors = ["Collator", "DateTimeFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "ListFormat", "Segmenter", "DurationFormat"];

it.each(constructors)("keeps omitted Intl.%s options free of inherited properties", async name => {
  expect(await run(`Object.defineProperty(Object.prototype,'localeMatcher',{get(){throw 'inherited options'}});
    new Intl.${name}('en'); return true;`)).toMatchObject({ok: true, returnValue: true});
});

it.each([...constructors, "DisplayNames"])("keeps omitted Intl.%s.supportedLocalesOf options free of inherited properties", async name => {
  expect(await run(`Object.defineProperty(Object.prototype,'localeMatcher',{get(){throw 'inherited options'}});
    return Intl.${name}.supportedLocalesOf(['en']);`)).toMatchObject({ok: true, returnValue: ["en"]});
});

it.each(constructors)("still reads inherited properties of supplied Intl.%s options", async name => {
  expect(await run(`const events=[];
    const options=Object.create({get localeMatcher(){events.push('inherited');return 'lookup'}});
    new Intl.${name}('en',options); return events;`))
    .toMatchObject({ok: true, returnValue: ["inherited"]});
});

it.each([
  ["(1.234).toLocaleString('en')", "1.234"],
  ["(1234n).toLocaleString('en')", "1,234"],
  ["'a'.localeCompare('b','en')", -1],
  ["new Intl.Locale('en').toString()", "en"]
] as const)("ignores Object.prototype when options are omitted from %s", async (expression, expected) => {
  expect(await run(`Object.defineProperty(Object.prototype,'localeMatcher',{get(){throw 'inherited options'}});
    Object.defineProperty(Object.prototype,'language',{get(){throw 'inherited language'}});
    return ${expression};`)).toMatchObject({ok: true, returnValue: expected});
});

it("preserves omitted versus supplied Intl options after restoration", async () => {
  const source = `Object.prototype.maximumFractionDigits=1; await 0;
    return [new Intl.NumberFormat('en').resolvedOptions().maximumFractionDigits,
      new Intl.NumberFormat('en',{}).resolvedOptions().maximumFractionDigits];`;
  const pending = run(source);
  const snapshot = JSON.parse(await dump(pending));
  expect(await pending).toMatchObject({ok: true, returnValue: [3,1]});
  expect(await run(source,{snapshot})).toMatchObject({ok: true, returnValue: [3,1]});
});
