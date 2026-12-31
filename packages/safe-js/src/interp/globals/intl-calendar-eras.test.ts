import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../../index.js";

// Current ECMA-402 Calendar Era and MonthCode uses two eras for these calendars.
it.each([
  ["gregory", [-100, 2025]],
  ["islamic-civil", [600, 2025]],
  ["islamic-tbla", [600, 2025]],
  ["islamic-umalqura", [600, 2025]],
  ["japanese", [-100, 1850, 1880, 1920, 1930, 1990, 2025]],
  ["roc", [1900, 2025]]
])("distinguishes the eras of %s", async (calendar, years) => {
  expect(await run(`const f=new Intl.DateTimeFormat('en',{calendar:${JSON.stringify(calendar)},era:'long',year:'numeric',timeZone:'UTC'});
    const eras=${JSON.stringify(years)}.map(year=>{
      const date=new Date(0);date.setUTCFullYear(year,5,15);
      const parts=f.formatToParts(date),era=parts.find(p=>p.type==='era').value;
      if(!f.format(date).includes(era))throw 'Inconsistent format';
      return era;
    });return new Set(eras).size;`))
    .toMatchObject({ok:true,returnValue:years.length});
});

it.each([['buddhist',-600],['coptic',250],['ethioaa',-5550],['hebrew',-3800],['indian',70],['persian',600]])(
  "keeps the single era of %s on both sides of its epoch", async (calendar,year) => {
    expect(await run(`const f=new Intl.DateTimeFormat('en',{calendar:${JSON.stringify(calendar)},era:'long',year:'numeric',timeZone:'UTC'});
      return [${year},2025].map(year=>{
        const date=new Date(0);date.setUTCFullYear(year,5,15);
        return f.formatToParts(date).find(p=>p.type==='era').value;
      }).reduce((a,b)=>a===b);`)).toMatchObject({ok:true,returnValue:true});
  }
);

it("keeps the Ethiopic first era across negative and positive years", async () => {
  expect(await run(`const f=new Intl.DateTimeFormat('en',{calendar:'ethiopic',era:'long',year:'numeric',timeZone:'UTC'});
    const eras=[-6000,0,2025].map(year=>{
      const date=new Date(0);date.setUTCFullYear(year,5,15);
      return f.formatToParts(date).find(p=>p.type==='era').value;
    });return [eras[0]===eras[1],eras[1]!==eras[2]];`))
    .toMatchObject({ok:true,returnValue:[true,true]});
});

it.each(['UTC','America/New_York','Asia/Kolkata','+05:30'])("preserves local fields and zone names in %s", async timeZone => {
  const options={calendar:'islamic-civil',era:'long',year:'numeric',month:'numeric',day:'numeric',
    hour:'numeric',minute:'numeric',second:'numeric',timeZoneName:'long',timeZone};
  const source=`const options=${JSON.stringify(options)},date=new Date(0);date.setUTCFullYear(600,5,15);
    const f=new Intl.DateTimeFormat('en',options),parts=f.formatToParts(date);
    return [parts.filter(p=>!['year','era','literal'].includes(p.type)),
      parts.find(p=>p.type==='year').value,parts.find(p=>p.type==='era').value,
      parts.map(p=>p.value).join('')===f.format(date),date.toLocaleString('en',options)===f.format(date),
      Temporal.Instant.fromEpochMilliseconds(+date).toLocaleString('en',options)===f.format(date)];`;
  const date=new Date(0);date.setUTCFullYear(600,5,15);
  const preserved=new Intl.DateTimeFormat('en',options as Intl.DateTimeFormatOptions).formatToParts(date)
    .filter(p=>!['year','era','literal'].includes(p.type));
  expect(await run(source)).toMatchObject({ok:true,returnValue:[preserved,'23','Before Hijrah',true,true,true]});
});

it("labels both endpoints of a range crossing the Hijri epoch", async () => {
  expect(await run(`const a=new Date(0),b=new Date(0);a.setUTCFullYear(600,5,15);b.setUTCFullYear(2025,5,15);
    const f=new Intl.DateTimeFormat('en',{calendar:'islamic-civil',era:'long',year:'numeric',timeZone:'UTC'});
    const parts=f.formatRangeToParts(a,b);
    return [parts.filter(p=>p.type==='era').map(p=>[p.value,p.source]),
      parts.map(p=>p.value).join('')===f.formatRange(a,b)];`))
    .toMatchObject({ok:true,returnValue:[[['Before Hijrah','startRange'],['Anno Hegirae','endRange']],true]});
});

it("uses current eras for Temporal plain values and ZonedDateTime locale formatting", async () => {
  expect(await run(`const options={calendar:'islamic-civil',era:'long',year:'numeric'};
    const f=new Intl.DateTimeFormat('en',options),values=[
      new Temporal.PlainDate(600,6,15,'islamic-civil'),
      new Temporal.PlainDateTime(600,6,15,0,0,0,0,0,0,'islamic-civil'),
      new Temporal.PlainYearMonth(600,6,'islamic-civil',15)];
    return [values.map(value=>[f.format(value),value.toLocaleString('en',options)]),
      new Temporal.PlainDate(600,6,15,'islamic-civil').toZonedDateTime('Asia/Kolkata').toLocaleString('en',options)];`))
    .toMatchObject({ok:true,returnValue:[Array(3).fill(['23 Before Hijrah','23 Before Hijrah']),'23 Before Hijrah']});
});

it("uses Gregorian eras before the modern Japanese eras", async () => {
  expect(await run(`const f=new Intl.DateTimeFormat('en',{calendar:'japanese',era:'long',year:'numeric',timeZone:'UTC'});
    return [-100,1850].map(year=>{const date=new Date(0);date.setUTCFullYear(year,5,15);return f.format(date)});`))
    .toMatchObject({ok:true,returnValue:['101 Before Christ','1850 Anno Domini']});
});

it("uses the formatter calendar for ISO Temporal values and preserves explicit hour cycles", async () => {
  expect(await run(`const options={calendar:'islamic-civil',era:'long',year:'numeric',hour:'numeric',hourCycle:'h11',timeZone:'UTC'};
    const f=new Intl.DateTimeFormat('en-GB',options),date=new Date(0);date.setUTCFullYear(600,5,15);
    const plain=new Temporal.PlainDateTime(600,6,15);
    return [f.formatToParts(date).find(p=>p.type==='hour').value,
      f.format(plain).includes('Before Hijrah'),plain.toLocaleString('en-GB',options).includes('Before Hijrah'),
      plain.toLocaleString('en-u-ca-islamic-civil',{era:'long',year:'numeric'}).includes('Before Hijrah')];`))
    .toMatchObject({ok:true,returnValue:['0',true,true,true]});
});

it("formats Date endpoints with local days outside the Date range", async () => {
  expect(await run(`const options={calendar:'islamic-civil',era:'long',year:'numeric',timeZone:'-12:00',timeZoneName:'longOffset'};
    const f=new Intl.DateTimeFormat('en',options),parts=f.formatToParts(-8640000000000000);
    return [parts.find(p=>p.type==='era').value,parts.find(p=>p.type==='timeZoneName').value,
      parts.map(p=>p.value).join('')===f.format(-8640000000000000)];`))
    .toMatchObject({ok:true,returnValue:['Before Hijrah','GMT-12:00',true]});
});

it("preserves locale hour-cycle keywords when Temporal supplies the default time fields", async () => {
  expect(await run(`const f=new Intl.DateTimeFormat('en-u-ca-islamic-civil-hc-h11');
    const value=new Temporal.PlainDateTime(600,6,15);
    return [f.formatToParts(value).find(p=>p.type==='hour').value,
      value.toLocaleString('en-u-ca-islamic-civil-hc-h11')];`))
    .toMatchObject({ok:true,returnValue:['0',expect.stringContaining('0:00:00')]});
});

it("keeps distinct historical and daylight-saving zone names in ranges", async () => {
  expect(await run(`const a=new Date(0),b=new Date(0);a.setUTCFullYear(600,5,15);b.setUTCFullYear(2025,5,15);
    const f=new Intl.DateTimeFormat('en',{calendar:'islamic-civil',era:'long',year:'numeric',hour:'numeric',
      timeZone:'America/New_York',timeZoneName:'longOffset'});
    const parts=f.formatRangeToParts(a,b);
    return [parts.filter(p=>p.type==='timeZoneName').map(p=>[p.value,p.source]),
      parts.map(p=>p.value).join('')===f.formatRange(a,b)];`))
    .toMatchObject({ok:true,returnValue:[[['GMT-04:56:02','startRange'],['GMT-04:00','endRange']],true]});
});

it("keeps era formatting and bound-function identity through repeated checkpoints", async () => {
  const source=`let reads=0;const f=new Intl.DateTimeFormat('en',{calendar:'islamic-civil',era:'long',year:'numeric',
    get timeZone(){reads++;checkpoint();return 'Asia/Kolkata'}});
    const date=new Date(0);date.setUTCFullYear(600,5,15);const format=f.format;await 0;
    return [reads,format===f.format,format(date),f.formatToParts(date).map(p=>p.value).join('')];`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{checkpoint:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before checkpoint');})]);
  let snapshot;
  try {await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally {task.resume();}
  const first=await task;
  expect(first).toMatchObject({ok:true,returnValue:[1,true,'23 Before Hijrah','23 Before Hijrah']});
  for(let cycle=0;cycle<2;cycle++) {
    const restored=run(source,{snapshot,bindings:{checkpoint:declareHostOperation(()=>{throw new Error('Repeated getter');},'re-issue')}});
    snapshot=JSON.parse(await dump(restored));
    expect(await restored).toMatchObject({ok:true,returnValue:first.returnValue});
  }
});
