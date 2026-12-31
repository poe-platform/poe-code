import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../../index.js";

it.each(["format", "formatToParts", "formatRange", "formatRangeToParts"])(
  "formats the full Temporal range with %s", async method => {
    const source = `const results=[];
      for(const calendar of ['iso8601','gregory']) {
        const f=new Intl.DateTimeFormat('en',{calendar});
        const pairs=[
          [new Temporal.PlainDate(-271821,4,19,calendar),new Temporal.PlainDate(275760,9,13,calendar)],
          [new Temporal.PlainDateTime(-271821,4,19,0,0,0,0,0,1,calendar),new Temporal.PlainDateTime(275760,9,13,23,59,59,999,999,999,calendar)],
          [new Temporal.PlainYearMonth(-271821,4,calendar),new Temporal.PlainYearMonth(275760,9,calendar)]
        ];
        for(const [a,b] of pairs) {
          const values=${method.includes("Range") ? `[f.${method}(a,b)]` : `[f.${method}(a),f.${method}(b)]`};
          const text=values.map(value=>typeof value==='string'?value:value.map(p=>p.value).join('')).join(' ');
          results.push((text.includes('-271821')||text.includes('271822'))&&text.includes('275760'));
        }
      }
      return results;`;
    expect(await run(source)).toMatchObject({ok:true,returnValue:Array(6).fill(true)});
  }
);

it.each(["PlainDate", "PlainDateTime", "PlainYearMonth"])(
  "formats extreme %s values through toLocaleString", async kind => {
    const args = kind === "PlainYearMonth" ? "-271821,4,'gregory'" :
      kind === "PlainDate" ? "-271821,4,19,'gregory'" : "-271821,4,19,0,0,0,0,0,1,'gregory'";
    expect(await run(`const value=new Temporal.${kind}(${args});
      const text=value.toLocaleString('en',{calendar:'gregory'});
      return text.includes('-271821')||text.includes('271822');`))
      .toMatchObject({ok:true,returnValue:true});
  }
);

it.each(["iso8601","gregory"])("formats extreme month-day reference years in %s", async calendar => {
  expect(await run(`const calendar=${JSON.stringify(calendar)},options={calendar,month:'numeric',day:'numeric'};
    const f=new Intl.DateTimeFormat('en',options);
    const a=new Temporal.PlainMonthDay(4,19,calendar,-271821),b=new Temporal.PlainMonthDay(9,13,calendar,275760);
    return [a,b].map(value=>[Number(f.formatToParts(value).find(p=>p.type==='month').value),
      Number(f.formatToParts(value).find(p=>p.type==='day').value),f.format(value)===value.toLocaleString('en',options)]);`))
    .toMatchObject({ok:true,returnValue:[[4,19,true],[9,13,true]]});
});

it("preserves weekdays, non-Latin digits, and range part sources at the boundary", async () => {
  const source = `const f=new Intl.DateTimeFormat('en-u-nu-arab',{calendar:'iso8601',weekday:'long',year:'numeric',month:'numeric',day:'numeric'});
    const a=new Temporal.PlainDate(-271821,4,19),b=new Temporal.PlainDate(275760,9,13);
    const first=f.formatToParts(a),last=f.formatToParts(b),range=f.formatRangeToParts(a,b);
    return [first.find(p=>p.type==='weekday').value,last.find(p=>p.type==='weekday').value,
      first.find(p=>p.type==='year').value,last.find(p=>p.type==='year').value,
      range.filter(p=>p.type==='year').map(p=>p.source),
      range.map(p=>p.value).join('')===f.formatRange(a,b),first.map(p=>p.value).join('')===f.format(a)];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[
    "Monday","Saturday","٢٧١٨٢٢","٢٧٥٧٦٠",["startRange","endRange"],true,true
  ]});
});

it.each(["buddhist","chinese","coptic","dangi","ethioaa","ethiopic","gregory","hebrew",
  "indian","islamic-civil","islamic-tbla","islamic-umalqura","iso8601","japanese","persian","roc"])(
  "formats boundary dates in the %s calendar", async calendar => {
    const source=`const calendar=${JSON.stringify(calendar)},results=[];
      const a=new Temporal.PlainDate(-271821,4,19,calendar),b=new Temporal.PlainDate(275760,9,13,calendar);
      for(const locale of ['en','ar-EG']) {
        const options={calendar,year:'numeric',month:'long',day:'numeric'};
        const f=new Intl.DateTimeFormat(locale,options),parts=f.formatRangeToParts(a,b);
        results.push(f.resolvedOptions().calendar===calendar,
          parts.some(p=>p.source==='startRange'),parts.some(p=>p.source==='endRange'),
          parts.every(p=>typeof p.value==='string' && p.value.length>0),
          parts.map(p=>p.value).join('')===f.formatRange(a,b),
          f.format(a)===a.toLocaleString(locale,options),f.format(b)===b.toLocaleString(locale,options));
      }return results;`;
    expect(await run(source)).toMatchObject({ok:true,returnValue:Array(14).fill(true)});
  }
);

it("preserves reversed operand order and calendar errors for extreme inputs", async () => {
  expect(await run(`const a=new Temporal.PlainDate(-271821,4,19),b=new Temporal.PlainDate(275760,9,13);
    const f=new Intl.DateTimeFormat('en'),errors=[];
    const parts=f.formatRangeToParts(b,a);
    try{f.format(new Temporal.PlainDate(-271821,4,19,'buddhist'))}catch(e){errors.push(e.name)}
    try{new Intl.DateTimeFormat('en',{hour:'numeric'}).format(a)}catch(e){errors.push(e.name)}
    return [parts.filter(p=>p.type==='year').map(p=>[p.value,p.source]),
      parts.map(p=>p.value).join('')===f.formatRange(b,a),errors];`))
    .toMatchObject({ok:true,returnValue:[[['275760','startRange'],['271822','endRange']],true,['RangeError','TypeError']]});
});

it("uses the current calendar fallback rules outside the Date range", async () => {
  expect(await run(`const value=new Temporal.PlainDate(-271821,4,19,'islamic-umalqura'),locale='ar-SA-u-ca-islamic-umalqura';
    const expected=value.toLocaleString(locale,{calendar:'islamic-umalqura'});
    return ['islamic','islamic-rgsa'].map(calendar=>
      value.toLocaleString(locale,{calendar})===expected && new Intl.DateTimeFormat(locale,{calendar}).format(value)===expected);`))
    .toMatchObject({ok:true,returnValue:[true,true]});
});

it("retains the boundary formatter and completed reads across repeated checkpoints", async () => {
  const source = `let reads=0;
    const f=new Intl.DateTimeFormat('en',{get calendar(){reads++;checkpoint();return 'gregory'}});
    const a=new Temporal.PlainDate(-271821,4,19,'gregory'),b=new Temporal.PlainDate(275760,9,13,'gregory');
    const format=f.format;await 0;
    return [format===f.format,reads,format(a),f.formatRange(a,b)];`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{checkpoint:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before checkpoint");})]);
  let snapshot;
  try {await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally {task.resume();}
  const first=await task;
  expect(first).toMatchObject({ok:true,returnValue:[true,1,expect.any(String),expect.any(String)]});
  for(let cycle=0;cycle<2;cycle++) {
    const restored=run(source,{snapshot,bindings:{checkpoint:declareHostOperation(()=>{throw new Error("Repeated completed getter");},"re-issue")}});
    snapshot=JSON.parse(await dump(restored));
    expect(await restored).toMatchObject({ok:true,returnValue:first.returnValue});
  }
});
