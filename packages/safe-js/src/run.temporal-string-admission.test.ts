import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

const types=["PlainDate","PlainDateTime","PlainMonthDay","PlainYearMonth","ZonedDateTime","PlainTime"];

it.each(types.flatMap(type=>["from","with"].map(method=>({type,method}))))(
  "retains $type $method execution when option string admission fails",async({type,method})=>{
    const source=`let calls=0;const base=Temporal.${type}.from({year:2000,month:1,day:1,hour:1,timeZone:"UTC"});
      try{${method==="from"?`Temporal.${type}.from`:'base.with'}({year:2000,month:1,day:1,hour:1${method==="from"?',timeZone:"UTC"':''}},
        {overflow:{toString(){calls++;mark();return 10n**100n}}})}catch(e){return [e.name,calls]}`;
    const mark=vi.fn();
    const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}}))
      .toMatchObject({ok:true,returnValue:["RangeError",1]});
    expect(mark).toHaveBeenCalledOnce();
    if(type==="PlainDate"&&method==="from") for(const change of ["missing primitive","object primitive","cursor","numeric field"]) {
      const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
      const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainDate.from");
      const progress=heap[frame.state.id].entries,field=heap[progress.field.id].entries;
      if(change==="missing primitive")delete field.current;
      if(change==="object primitive")field.current=progress.normalized;
      if(change==="cursor")field.cursor=1;
      if(change==="numeric field"){progress.phase="fields";progress.index=0;delete progress.settings;}
      expect(()=>restore(invalid,{source,bindings:{mark}}),change).toThrow(SnapshotValidationError);
    }
  }
);

it.each(types.filter(type=>type!=="PlainTime"))("retains %s era conversion when string admission fails",async type=>{
  const source=`let calls=0;try{Temporal.${type}.from({calendar:"gregory",eraYear:2000,month:1,day:1,timeZone:"UTC",
    era:{toString(){calls++;mark();return 10n**100n}}})}catch(e){return [e.name,calls]}`;
  const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}}))
    .toMatchObject({ok:true,returnValue:["RangeError",1]});
  expect(mark).toHaveBeenCalledOnce();
});
