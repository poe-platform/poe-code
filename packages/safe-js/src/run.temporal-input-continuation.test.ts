import {expect, it} from "vitest";
import {Budget, createRealm, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";
const constructors = ["PlainDate", "PlainDateTime", "PlainMonthDay", "PlainYearMonth", "ZonedDateTime"];

it.each(constructors)("preserves %s era validation and completed reads across JSON checkpoints", async name => {
  const source=`const log=[];try {
    Temporal.${name}.from({calendar:"gregory",era:{toString(){log.push("era");return "ce"}},eraYear:2000,month:1,day:1,timeZone:"UTC"},
      {get overflow(){log.push("overflow");mark();return "constrain"}});
  } catch(e) { log.push(e.name); } return log;`;
  const expected={ok:true,returnValue:["era","overflow"]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try { await original.pause(); snapshot=JSON.parse(await dump(original)); }
  finally { original.resume(); expect(await original).toMatchObject(expected); }
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated completed option getter");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(constructors.flatMap(name => ["from", "with"].map(method => ({name,method}))))(
  "retains each getter and coercion through $name $method", async ({name,method}) => {
    const source=`const base=Temporal.${name}.from({calendar:"gregory",year:2000,month:1,day:1,timeZone:"UTC"});
      const input={get calendar(){delete this.calendar;mark(1);return ${method === "from" ? '"gregory"' : 'undefined'}},
        get month(){delete this.month;mark(2);return {valueOf(){mark(3);return 2}}},year:2000,day:29${method === "from" ? ',timeZone:"UTC"' : ''}};
      const options={get overflow(){delete this.overflow;mark(4);return {toString(){mark(5);return "reject"}}}};
      const result=${method === "from" ? `Temporal.${name}.from` : 'base.with'}(input,options);
      return [result.calendarId,result.monthCode,result instanceof Temporal.${name}];`;
    const expected={ok:true,returnValue:["gregory","M02",true]};
    let snapshot:RunSnapshot|undefined;
    for(let step=1;step<=5;step++) {
      const entered=Promise.withResolvers<void>();
      const original=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
        if(index<step)throw new Error("Repeated completed Temporal read");
        if(index===step)entered.resolve();
      },"re-issue")}});
      await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
      try { await original.pause(); snapshot=JSON.parse(await dump(original)); }
      finally { original.resume(); expect(await original).toMatchObject(expected); }
    }
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
      throw new Error("Repeated completed Temporal conversion");
    },"re-issue")}})).toMatchObject(expected);
  }
);

it.each(constructors)("resumes nested %s conversions and preserves thrown identity", async name => {
  const source = `const log=[],failure={};try {
    Temporal.${name}.from({year:2000,month:1,day:1,timeZone:"UTC"}, {get overflow(){
      log.push("outer");
      Temporal.${name}.from({year:2000,month:2,day:1,timeZone:"UTC"}, {get overflow(){
        log.push("inner");mark();throw failure;
      }});
    }});
  } catch(e) {log.push(e===failure);} finally {log.push("finally");} return log;`;
  const expected = {ok:true,returnValue:["outer","inner",true,"finally"]};
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings:{mark:declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot;
  try {await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated nested getter");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(constructors)("recovers %s conversion in a persistent realm after a step limit", async name => {
  const source = `globalThis.calls=0;globalThis.result=Temporal.${name}.from({year:2000,month:1,day:1,timeZone:"UTC"},
    {get overflow(){calls++;for(let i=0;i<30;i++){}return "constrain"}});`;
  const realm=createRealm({budget:new Budget({maxSteps:60})});
  let snapshot;
  try {
    await expect(realm.evaluate(source)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  } finally {await realm.close();}
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot});
    try {expect(await restored.evaluate(`return [calls,result.monthCode,Object.getPrototypeOf(result)===Temporal.${name}.prototype];`))
      .toMatchObject({ok:true,returnValue:[1,"M01",true]});}
    finally {await restored.close();}
  }
});

it.each(constructors.flatMap(name=>["string","fields","with"].map(kind=>({name,kind}))))(
  "continues $name $kind input across tiny step budgets", async ({name,kind})=>{
    const string=name === "ZonedDateTime" ? "2000-02-29T00:00[UTC]" : "2000-02-29";
    const input=kind === "string" ? JSON.stringify(string)
      : `{get monthCode(){calls++;return {toString(){calls++;return "M02"}}},day:29,year:2000${kind === "fields" ? ',calendar:"gregory",timeZone:"UTC"' : ''}}`;
    const source=`let calls=0;const base=Temporal.${name}.from({calendar:"gregory",year:2000,month:1,day:1,timeZone:"UTC"});await 0;
      const result=${kind === "with" ? 'base.with' : `Temporal.${name}.from`}(${input},
      {get overflow(){calls++;return {toString(){calls++;return "reject"}}}});return [result.monthCode,calls];`;
    const expected={ok:true,returnValue:["M02",kind === "string" ? 2 : 4]};
    const initial=run(source);
    let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
    expect(await initial).toMatchObject(expected);
    for(let slice=0;slice<60;slice++) {
      const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
      try { result=await task;break; }
      catch(error) { expect(error).toMatchObject({budget:"steps"}); }
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    }
    expect(result).toMatchObject(expected);
  }
);
