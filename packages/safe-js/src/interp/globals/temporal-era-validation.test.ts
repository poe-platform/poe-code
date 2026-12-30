import {expect, it} from "vitest";
import {run} from "../../index.js";

const constructors = ["PlainDate", "PlainDateTime", "PlainMonthDay", "PlainYearMonth", "ZonedDateTime"];

it.each(constructors)("matches %s era names exactly", async name => {
  const eras = [
    ["buddhist", "BE"], ["buddhist", "b e"], ["buddhist", "bé"], ["buddhist", "b-e"],
    ["coptic", "aM"], ["ethioaa", "Aa"], ["ethiopic", "AA"], ["gregory", "cE"],
    ["hebrew", "Am"], ["indian", "SHAKA"], ["islamic-civil", "aH"],
    ["islamic-tbla", "Bh"], ["islamic-umalqura", "AH"], ["japanese", "reIwa"],
    ["persian", "Ap"], ["roc", "RoC"], ["gregory", "a"], ["gregory", "b"]
  ];
  expect(await run(`return ${JSON.stringify(eras)}.map(([calendar,era])=>{
    try { Temporal.${name}.from({calendar,era,eraYear:1,month:1,day:1,timeZone:"UTC"}); return "accepted"; }
    catch(e) { return e.name; }
  });`)).toMatchObject({ok:true, returnValue:eras.map(() => "RangeError")});
});

it.each(constructors)("preserves canonical %s eras and specified aliases", async name => {
  const eras = [
    ["buddhist", "be"], ["coptic", "am"], ["ethioaa", "aa"], ["ethiopic", "aa"],
    ["gregory", "ce"], ["gregory", "ad"], ["gregory", "bce"], ["gregory", "bc"],
    ["hebrew", "am"], ["indian", "shaka"], ["islamic-civil", "ah"], ["islamic-tbla", "bh"],
    ["japanese", "reiwa"], ["japanese", "ad"], ["persian", "ap"], ["roc", "roc"], ["roc", "broc"]
  ];
  expect(await run(`return ${JSON.stringify(eras)}.map(([calendar,era])=>
    Temporal.${name}.from({calendar,era,eraYear:1,month:1,day:1,timeZone:"UTC"}) instanceof Temporal.${name});`
  )).toMatchObject({ok:true, returnValue:eras.map(() => true)});
});

it.each(constructors)("validates %s.with eras after coercion and options", async name => {
  expect(await run(`const log=[];
    const value=Temporal.${name}.from({calendar:"gregory",year:2000,month:1,day:1,timeZone:"UTC"});
    try { value.with({era:{toString(){log.push("era");return "CE"}},get eraYear(){log.push("eraYear");return 2001}},
      {get overflow(){log.push("overflow");return "constrain"}}); }
    catch(e) { log.push(e.name); }
    return log;`)).toMatchObject({ok:true, returnValue:["era", "eraYear", "overflow", "RangeError"]});
});

it.each(constructors)("preserves %s missing-field and abrupt-option precedence", async name => {
  expect(await run(`const log=[];
    try { Temporal.${name}.from({calendar:"gregory",era:"CE",month:1,day:1,timeZone:"UTC"}); }
    catch(e) { log.push(e.name); }
    const reason={};
    try { Temporal.${name}.from({calendar:"gregory",era:"CE",eraYear:2000,month:1,day:1,timeZone:"UTC"},
      {get overflow(){throw reason}}); }
    catch(e) { log.push(e===reason); }
    const iso=Temporal.${name}.from({year:2000,month:1,day:1,timeZone:"UTC",get era(){throw reason}});
    log.push(iso.calendarId);return log;`
  )).toMatchObject({ok:true,returnValue:["TypeError",true,"iso8601"]});
});

it.each(["from", "with"])("requires paired PlainMonthDay era fields through %s", async method => {
  expect(await run(`const base=Temporal.PlainMonthDay.from({calendar:"gregory",monthCode:"M01",day:1});
    return [{era:"ce"},{era:"CE"},{era:"be"},{eraYear:2000}].map(fields=>{
      const log=[];const input={monthCode:"M01",day:2,...fields};
      const options={get overflow(){log.push("overflow");return "constrain"}};
      try { ${method === "from" ? 'Temporal.PlainMonthDay.from({calendar:"gregory",...input},options)' : 'base.with(input,options)'}; }
      catch(e) { log.push(e.name); }return log;
    });`)).toMatchObject({ok:true,returnValue:Array.from({length:4},()=>["overflow","TypeError"])});
});

it.each([
  'Temporal.Duration.compare({days:1},{days:2},{relativeTo:input})',
  'Temporal.Duration.from({days:1}).total({relativeTo:input,unit:"hours"})',
  'Temporal.Duration.from({days:1}).round({relativeTo:input,smallestUnit:"hours"})',
  'Temporal.PlainMonthDay.from("2000-01-01[u-ca=gregory]").toPlainDate(input)'
])("rejects normalized era aliases through %s", async expression => {
  expect(await run(`const input={calendar:"gregory",era:"a",eraYear:2000,month:1,day:1};
    try { ${expression}; return "accepted"; } catch(e) { return e.name; }`
  )).toMatchObject({ok:true, returnValue:"RangeError"});
});

