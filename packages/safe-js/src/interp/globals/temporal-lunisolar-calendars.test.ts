import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "../../index.js";

it("uses the current Chinese leap month in 1987 for fields and construction",async()=>{
  expect(await run(`const a=new Temporal.PlainDate(1987,7,26,'chinese');
    const b=Temporal.PlainDate.from({calendar:'chinese',year:1987,monthCode:'M06L',day:1});
    const c=new Temporal.PlainDate(1987,8,24,'chinese');
    return [[a.year,a.month,a.monthCode,a.day],a.equals(b),c.monthCode];`))
    .toMatchObject({ok:true,returnValue:[[1987,7,'M06L',1],true,'M07']});
});

it("uses the same Chinese year boundaries for length and date arithmetic",async()=>{
  expect(await run(`return [2026,2027,2029,2030].map(year=>{
    const d=new Temporal.PlainDate(year,6,15,'chinese');
    const start=Temporal.PlainDate.from({calendar:'chinese',year:d.year,month:1,day:1});
    return [d.daysInYear,start.until(start.add({years:1}),{largestUnit:'days'}).days];
  });`)).toMatchObject({ok:true,returnValue:[[354,354],[354,354],[355,355],[354,354]]});
});

it("keeps numeric Intl month fields consistent with the Chinese leap-month code",async()=>{
  expect(await run(`const d=new Temporal.PlainDate(1987,7,26,'chinese');
    const f=new Intl.DateTimeFormat('en',{calendar:'chinese',year:'numeric',month:'numeric',day:'numeric',timeZone:'UTC'});
    const parts=f.formatToParts(new Date('1987-07-26T00:00:00Z'));
    const month=parts.find(p=>p.type==='month').value;
    return [d.monthCode,parseInt(month),Number.isInteger(+month),parts.find(p=>p.type==='relatedYear').value,
      f.format(d)===d.toLocaleString('en',{calendar:'chinese',year:'numeric',month:'numeric',day:'numeric'})];`))
    .toMatchObject({ok:true,returnValue:['M06L',6,false,'1987',true]});
});

it.each(['PlainDateTime','PlainYearMonth','ZonedDateTime'])("uses the same leap month for %s getters and arithmetic",async kind=>{
  const value=kind==='PlainDateTime'?"new Temporal.PlainDateTime(1987,7,26,12,0,0,0,0,0,'chinese')":
    kind==='PlainYearMonth'?"new Temporal.PlainYearMonth(1987,7,'chinese',26)":
      "Temporal.Instant.from('1987-07-26T12:00Z').toZonedDateTimeISO('Asia/Shanghai').withCalendar('chinese')";
  expect(await run(`const value=${value};
    return [value.year,value.month,value.monthCode,value.daysInYear,value.add({months:1}).monthCode];`))
    .toMatchObject({ok:true,returnValue:[1987,7,'M06L',384,'M07']});
});

it.each(['chinese','dangi'])("round-trips the full Temporal range in %s",async calendar=>{
  expect(await run(`const calendar=${JSON.stringify(calendar)};
    return [[-271821,4,19],[-250000,6,15],[250000,6,15],[275760,9,13]].map(([year,month,day])=>{
      const value=new Temporal.PlainDate(year,month,day,calendar);
      const copy=Temporal.PlainDate.from({calendar,year:value.year,monthCode:value.monthCode,day:value.day});
      return [value.equals(copy),value.monthsInYear>=12,value.daysInMonth>=29,value.daysInYear>=353];
    });`)).toMatchObject({ok:true,returnValue:Array(4).fill([true,true,true,true])});
});

it("retains calendar data semantics across repeated checkpoints without repeating conversion",async()=>{
  const source=`let reads=0;
    const value=Temporal.PlainDate.from({calendar:'chinese',get year(){reads++;checkpoint();return 1987},month:7,day:1});
    await 0;return [reads,value.monthCode,value.add({months:1}).monthCode,value.daysInYear];`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{checkpoint:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before checkpoint');})]);
  let snapshot;
  try {await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally {task.resume();}
  const first=await task;
  expect(first).toMatchObject({ok:true,returnValue:[1,'M06L','M07',384]});
  for(let cycle=0;cycle<2;cycle++) {
    const restored=run(source,{snapshot,bindings:{checkpoint:declareHostOperation(()=>{throw new Error('Repeated calendar conversion');},'re-issue')}});
    snapshot=JSON.parse(await dump(restored));expect(await restored).toMatchObject({ok:true,returnValue:first.returnValue});
  }
});
