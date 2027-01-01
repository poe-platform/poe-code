import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";
import * as zoneStrings from "./interp/temporal-time-zone-string.js";
import {readTemporalInputField,type TemporalFieldState} from "./interp/globals/temporal-input-state.js";

it("retains the normalized zone when string admission fails",async()=>{
  const parse=vi.spyOn(zoneStrings,"parseTemporalTimeZoneString"),state:TemporalFieldState={phase:"text",cursor:0,current:"+01"};
  try {
    for(let attempt=0;attempt<2;attempt++)
      await expect(readTemporalInputField(undefined,"timeZone",new Budget({stringLength:5}),undefined,state)).rejects.toMatchObject({budget:"stringLength"});
    expect(await readTemporalInputField(undefined,"timeZone",new Budget({stringLength:64}),undefined,state)).toBe("+01:00");
    expect(parse).toHaveBeenCalledTimes(1);
  } finally {parse.mockRestore();}
});

it.each([
  'Temporal.ZonedDateTime.from(input).timeZoneId',
  'new Temporal.Duration(0,0,0,1).total({unit:"day",relativeTo:input})',
  'new Temporal.Duration(0,0,0,1).round({smallestUnit:"day",relativeTo:input}).days',
])("validates saved zone admission in %s",async expression=>{
  const source=`const input={year:1970,month:1,day:1,timeZone:"+01"};return ${expression}`;
  const task=run(source,{budget:new Budget({stringLength:5})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  const entry=Object.entries(snapshot.heap).find(([,node]:[string,any])=>node.entries?.phase==="zone" && node.entries.current==="+01:00");
  expect(entry).toBeDefined();
  for(const change of [{current:7},{current:""},{cursor:1}]){
    const invalid=structuredClone(snapshot);Object.assign(invalid.heap[entry![0]].entries,change);
    await expect(run(source,{snapshot:invalid})).rejects.toThrow("Invalid saved time zone admission.");
  }
  Object.assign(snapshot.heap[entry![0]].entries,{phase:"text",current:"+01",cursor:3});
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:expression.includes(".from(")?"+01:00":1});
});

it.each([
  ['Temporal.ZonedDateTime.from(input).timeZoneId',"+01:00"],
  ['new Temporal.Duration(0,0,0,1).total({unit:"day",relativeTo:input})',1],
  ['new Temporal.Duration(0,0,0,1).round({smallestUnit:"day",relativeTo:input}).days',1],
])("does not repeat completed zone reads in %s",async(expression,expected)=>{
  const source=`let reads=0;const input={year:1970,month:1,day:1,get timeZone(){reads++;return "+01"}};
    return [${expression},reads]`;
  const parse=vi.spyOn(zoneStrings,"parseTemporalTimeZoneString");
  try {
    let snapshot;
    for(let cycle=0;cycle<2;cycle++){
      const task=run(source,{snapshot,budget:new Budget({stringLength:5})});
      await expect(task).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
    }
    expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:[expected,1]});
    expect(parse.mock.calls.filter(([input])=>input==="+01")).toHaveLength(1);
  } finally {parse.mockRestore();}
});
