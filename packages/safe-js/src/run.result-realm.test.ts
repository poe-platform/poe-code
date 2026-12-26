import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"canonical locales", expression:'foreign("Intl.getCanonicalLocales")(["en"])', prototype:"Array.prototype"},
  {name:"supported values", expression:'foreign("Intl.supportedValuesOf")("calendar")', prototype:"Array.prototype"},
  {name:"Locale week info", expression:'foreign("new Intl.Locale(\'en\')").getWeekInfo()', prototype:"Object.prototype"},
  {name:"Locale weekend", expression:'foreign("new Intl.Locale(\'en\')").getWeekInfo().weekend', prototype:"Array.prototype"},
  {name:"Locale calendars", expression:'foreign("new Intl.Locale(\'en\')").getCalendars()', prototype:"Array.prototype"},
  {name:"NumberFormat options", expression:'foreign("new Intl.NumberFormat(\'en\')").resolvedOptions()', prototype:"Object.prototype"},
  {name:"NumberFormat parts", expression:'foreign("new Intl.NumberFormat(\'en\')").formatToParts(1)', prototype:"Array.prototype"},
  {name:"NumberFormat part", expression:'foreign("new Intl.NumberFormat(\'en\')").formatToParts(1)[0]', prototype:"Object.prototype"},
  {name:"NumberFormat supported locales", expression:'foreign("Intl.NumberFormat.supportedLocalesOf")(["en"])', prototype:"Array.prototype"},
  {name:"DateTimeFormat options", expression:'foreign("new Intl.DateTimeFormat(\'en\',{timeZone:\'UTC\'})").resolvedOptions()', prototype:"Object.prototype"},
  {name:"Collator options", expression:'foreign("new Intl.Collator(\'en\')").resolvedOptions()', prototype:"Object.prototype"},
  {name:"DisplayNames options", expression:'foreign("new Intl.DisplayNames(\'en\',{type:\'language\'})").resolvedOptions()', prototype:"Object.prototype"},
  {name:"DurationFormat part", expression:'foreign("new Intl.DurationFormat(\'en\')").formatToParts({seconds:1})[0]', prototype:"Object.prototype"},
  {name:"ListFormat part", expression:'foreign("new Intl.ListFormat(\'en\')").formatToParts(["a","b"])[0]', prototype:"Object.prototype"},
  {name:"PluralRules options", expression:'foreign("new Intl.PluralRules(\'en\')").resolvedOptions()', prototype:"Object.prototype"},
  {name:"RelativeTimeFormat part", expression:'foreign("new Intl.RelativeTimeFormat(\'en\')").formatToParts(1,"day")[0]', prototype:"Object.prototype"},
  {name:"Segmenter containing", expression:'foreign("new Intl.Segmenter(\'en\')").segment("hi").containing(0)', prototype:"Object.prototype"},
  {name:"Segmenter iterator result", expression:'foreign("new Intl.Segmenter(\'en\')").segment("hi")[Symbol.iterator]().next()', prototype:"Object.prototype"},
  {name:"TextEncoder result", expression:'foreign("new TextEncoder()").encodeInto("hi",new Uint8Array(3))', prototype:"Object.prototype"},
])("retains the producing realm of $name", async ({expression, prototype}) => {
  const owner = await run("return eval");
  const source = `const result=${expression};mark();return [Object.getPrototypeOf(result)===foreign(${JSON.stringify(prototype)}),Object.getPrototypeOf(result)===${prototype}];`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached=resolve;});
  const original = run(source,{bindings:{foreign:owner.returnValue,
    mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
  await original.pause();
  let snapshot;
  try {snapshot=JSON.parse(await dump(original));} finally {original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[true,false]});
  expect(await run(source,{snapshot,bindings:{foreign:owner.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Completed work repeated");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:[true,false]});
});

it.each([
  'return foreign("Intl.getCanonicalLocales")(["en","fr"])',
  'return foreign("Intl.supportedValuesOf")("calendar")'
])("charges the caller for %s", async source => {
  const {Budget} = await import("./interp/budget.js");
  const ownerBudget = new Budget();
  const foreign = (await run("return eval", {budget:ownerBudget})).returnValue;
  const ownerSteps = ownerBudget.stepsUsed;
  const ownerSize = ownerBudget.currentDataSize;
  await expect(run(source, {bindings:{foreign}, budget:new Budget({arrayLength:1})}))
    .rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength"});
  expect(await run(source, {bindings:{foreign}})).toMatchObject({ok:true});
  expect(ownerBudget.stepsUsed).toBe(ownerSteps);
  expect(ownerBudget.currentDataSize).toBe(ownerSize);
});
