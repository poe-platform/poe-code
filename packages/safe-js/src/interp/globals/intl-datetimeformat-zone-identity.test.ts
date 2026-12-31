import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../../index.js";
import {createSandboxDateTimeFormat, dateTimeFormatState} from "../intl-datetimeformat.js";
import {serialize} from "../../snapshot/serialize.js";
import {restore} from "../../snapshot/restore.js";

it("preserves named time-zone aliases with their IANA casing", async () => {
  const source = `return ['asia/kolkata','ASIA/CALCUTTA','america/argentina/buenos_aires',
    'australia/canberra','etc/utc','etc/gmt','gmt','utc','+0530','-00:00'].map(timeZone =>
      new Intl.DateTimeFormat('en', {timeZone}).resolvedOptions().timeZone);`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [
    "Asia/Kolkata", "Asia/Calcutta", "America/Argentina/Buenos_Aires", "Australia/Canberra",
    "Etc/UTC", "Etc/GMT", "GMT", "UTC", "+05:30", "+00:00"
  ]});
});

it("uses equivalent aliases for numeric and Temporal formatting", async () => {
  const source = `const options={year:'numeric',month:'long',day:'numeric',hour:'numeric',minute:'numeric'};
    const a=new Intl.DateTimeFormat('en',{...options,timeZone:'Asia/Kolkata'});
    const b=new Intl.DateTimeFormat('en',{...options,timeZone:'Asia/Calcutta'});
    return [a.resolvedOptions().timeZone,b.resolvedOptions().timeZone,
      ...[0,new Temporal.Instant(0n)].map(value=>a.format(value)===b.format(value)),
      JSON.stringify(a.formatToParts(0))===JSON.stringify(b.formatToParts(0)),
      a.formatRange(0,86400000)===b.formatRange(0,86400000)];`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: ["Asia/Kolkata", "Asia/Calcutta", true, true, true, true]});
});

it.each(["conversion", "created"])("retains the zone and completed option reads across repeated %s checkpoints", async phase => {
  const source = `let reads=0,conversions=0,years=0;
    const f=new Intl.DateTimeFormat('en',{get timeZone(){reads++;return {toString(){conversions++;
      ${phase === "conversion" ? 'checkpoint();' : ''}return 'australia/canberra'}}},get year(){years++;return 'numeric'}});
    const format=f.format;${phase === "created" ? 'checkpoint();' : ''}
    await 0;return [f.resolvedOptions().timeZone,format(0),f.format===format,reads,conversions,years];`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{checkpoint:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before checkpoint");})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:["Australia/Canberra","1970",true,1,1,1]});}
  for(let cycle=0;cycle<2;cycle++){
    const restored=run(source,{snapshot,bindings:{checkpoint:declareHostOperation(()=>{throw new Error("Repeated completed conversion");},"re-issue")}});
    snapshot=JSON.parse(await dump(restored));
    expect(await restored).toMatchObject({ok:true,returnValue:["Australia/Canberra","1970",true,1,1,1]});
  }
});

it("keeps resolved zone identity in older snapshots that canonicalized an alias", () => {
  const source="return 0";
  const value=createSandboxDateTimeFormat('en',{timeZone:'Australia/Sydney'});
  dateTimeFormatState(value).requestedOptions={timeZone:'Australia/Canberra'};
  const saved=serialize({source,currentAstNodeId:1,scopeChain:[{id:'module',bindings:{value}}],callStack:[],pendingPromises:[],moduleBindings:{}});
  const restored=restore(JSON.parse(JSON.stringify(saved)),{source}).currentScope.lookup('value').value;
  expect(dateTimeFormatState(restored).options.timeZone).toBe('Australia/Sydney');
  expect(dateTimeFormatState(restored).requestedOptions?.timeZone).toBe('Australia/Canberra');
});
