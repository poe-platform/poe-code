import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each(["locale","option"])("retains a shared Intl %s primitive at string admission",async kind=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const source=kind==="locale"?`try{return Intl.getCanonicalLocales([${value}])}catch(e){return e.name}`:
    `try{return new Intl.Collator("en",{sensitivity:${value}})}catch(e){return e.name}`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"RangeError"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  'Intl.Collator.supportedLocalesOf([VALUE])',
  'new Intl.Collator([VALUE])',
  '(0).toLocaleString([VALUE])',
  'new Date(0).toLocaleString([VALUE])',
  'Intl.Collator.supportedLocalesOf("en",{localeMatcher:VALUE})',
  'new Intl.DateTimeFormat("en",{weekday:VALUE})',
  'new Intl.NumberFormat("en",{notation:VALUE})',
  'new Intl.NumberFormat("en",{roundingMode:VALUE})',
  'new Intl.PluralRules("en",{type:VALUE})',
  'new Intl.ListFormat("en",{style:VALUE})',
  'new Intl.RelativeTimeFormat("en",{style:VALUE})',
  'new Intl.DisplayNames("en",{type:VALUE})',
  'new Intl.Segmenter("en",{granularity:VALUE})',
  'new Intl.Locale("en",{calendar:VALUE})',
])("retains shared conversion in %s",async expression=>{
  const source=`try{return ${expression.replace("VALUE",'{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}')}}catch(e){return e.name}`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const again=run(source,{snapshot,bindings:{mark},budget:new Budget({maxSteps:1})});
  await expect(again).rejects.toMatchObject({budget:"steps"});
  snapshot=JSON.parse(await dump(again,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"RangeError"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(['Symbol("x")','undefined','null'])("preserves primitive %s conversion errors",async primitive=>{
  const expected=primitive.startsWith("Symbol")?"TypeError":"RangeError";
  const value=`{toString(){return ${primitive}}}`;
  for(const expression of [`Intl.getCanonicalLocales([${value}])`,`new Intl.Collator("en",{sensitivity:${value}})`])
    expect(await run(`try{${expression}}catch(e){return e.name}`)).toMatchObject({ok:true,returnValue:expected});
});
