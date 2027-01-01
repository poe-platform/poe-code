import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";
import * as calendarStrings from "./interp/temporal-time-zone-string.js";
import {readTemporalCalendarIdentifier} from "./interp/globals/temporal-calendar-identifier.js";

it("retains the canonical calendar when its admission fails",()=>{
  const parse=vi.spyOn(calendarStrings,"parseTemporalCalendarString"),progress={cursor:0};
  try {
    for(let attempt=0;attempt<2;attempt++)
      expect(()=>readTemporalCalendarIdentifier("islamicc",new Budget({stringLength:8}),progress)).toThrow();
    expect(readTemporalCalendarIdentifier("islamicc",new Budget({stringLength:64}),progress)).toBe("islamic-civil");
    expect(parse).toHaveBeenCalledTimes(1);
  } finally {parse.mockRestore();}
});

it.each(["total({unit:'day',relativeTo:input})","round({smallestUnit:'day',relativeTo:input}).days"])
  ("preserves relative calendar admission in Duration.%s",async operation=>{
    const source=`let reads=0;const input={get calendar(){reads++;return "islamicc"},year:1447,month:1,day:1};
      return [new Temporal.Duration(0,0,0,1).${operation},reads]`;
    const parse=vi.spyOn(calendarStrings,"parseTemporalCalendarString");
    try {
      let snapshot;
      for(let cycle=0;cycle<2;cycle++){
        const task=run(source,{snapshot,budget:new Budget({stringLength:8})});
        await expect(task).rejects.toMatchObject({budget:"stringLength"});
        snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
        expect(snapshot.execution).toBeDefined();
      }
      expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:[1,1]});
      expect(parse.mock.calls.filter(([input])=>input==="islamicc")).toHaveLength(1);
    } finally {parse.mockRestore();}
  });

it.each([
  'new Temporal.PlainDate(2000,1,1).withCalendar("islamicc").calendarId',
  'Temporal.PlainDate.from({year:1447,month:1,day:1,calendar:"islamicc"}).calendarId',
  'new Temporal.Duration(0,0,0,1).total({unit:"day",relativeTo:{year:1447,month:1,day:1,calendar:"islamicc"}})',
])("validates retained calendar identifiers in %s",async expression=>{
  const source=`return ${expression}`,task=run(source,{budget:new Budget({stringLength:8})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  const entry=Object.entries(snapshot.heap).find(([,node]:[string,any])=>node.entries?.identifier==="islamic-civil");
  expect(entry).toBeDefined();
  for(const change of [{identifier:7},{identifier:""},{cursor:0}]){
    const invalid=structuredClone(snapshot);
    Object.assign(invalid.heap[entry![0]].entries,change);
    await expect(run(source,{snapshot:invalid})).rejects.toThrow("Invalid saved calendar identifier.");
  }
  // Older checkpoints have the input cursor but no retained canonical name.
  delete snapshot.heap[entry![0]].entries.identifier;
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:expression.includes(".total(")?1:"islamic-civil"});
});

it.each([
  'new Temporal.PlainDate(2000,1,1).withCalendar("islamicc")',
  'new Temporal.PlainDateTime(2000,1,1).withCalendar("islamicc")',
  'new Temporal.ZonedDateTime(0n,"UTC").withCalendar("islamicc")',
  'Temporal.PlainDate.from(input)',
  'Temporal.PlainDateTime.from(input)',
  'Temporal.PlainYearMonth.from(input)',
  'Temporal.PlainMonthDay.from(input)',
  'Temporal.ZonedDateTime.from(input)',
])("does not repeat calendar conversion after restoring %s",async expression=>{
  const source=`let reads=0;const input={get calendar(){reads++;return "islamicc"},year:1447,month:1,day:1,timeZone:"UTC"};
    const result=${expression};return [result.calendarId,reads]`;
  const parse=vi.spyOn(calendarStrings,"parseTemporalCalendarString");
  try {
    let snapshot;
    for(let cycle=0;cycle<2;cycle++){
      const task=run(source,{snapshot,budget:new Budget({stringLength:8})});
      await expect(task).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
      expect(snapshot.execution).toBeDefined();
    }
    expect(await run(source,{snapshot,budget:new Budget({stringLength:64})}))
      .toMatchObject({ok:true,returnValue:["islamic-civil",expression.includes("from(input)")?1:0]});
    expect(parse.mock.calls.filter(([input])=>input==="islamicc")).toHaveLength(1);
  } finally {parse.mockRestore();}
});
