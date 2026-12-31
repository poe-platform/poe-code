import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "../../index.js";
import {createSandboxDateTimeFormat,dateTimeFormatState} from "../intl-datetimeformat.js";
import {serialize} from "../../snapshot/serialize.js";
import {restore} from "../../snapshot/restore.js";

it.each(['islamic','islamic-rgsa','ISLAMIC','ISLAMIC-RGSA'])("ignores unavailable %s in options and locale negotiation",async calendar=>{
  const source=`const calendar=${JSON.stringify(calendar)},options={timeZone:'UTC'};
    const direct=new Intl.DateTimeFormat('en',{...options,calendar}).resolvedOptions();
    const extension=new Intl.DateTimeFormat('en-u-ca-'+calendar,options).resolvedOptions();
    const retained=new Intl.DateTimeFormat('en-u-ca-hebrew',{...options,calendar}).resolvedOptions();
    const keywords=new Intl.DateTimeFormat('en-u-ca-'+calendar+'-hc-h23-nu-arab',{...options,hour:'numeric'}).resolvedOptions();
    return [direct.calendar,extension.calendar,extension.locale,retained.calendar,retained.locale,
      keywords.calendar,keywords.hourCycle,keywords.numberingSystem];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:['gregory','gregory','en','hebrew','en-u-ca-hebrew','gregory','h23','arab']});
});

it("keeps other Unicode keywords and the caller's Locale object intact",async()=>{
  expect(await run(`const locale=new Intl.Locale('en-u-attr-ca-islamic-rgsa-hc-h23-nu-arab-x-ca-islamic');
    const f=new Intl.DateTimeFormat(locale,{timeZone:'UTC',hour:'numeric'}),options=f.resolvedOptions();
    return [options.calendar,options.hourCycle,options.numberingSystem,locale.calendar,locale.toString(),
      Intl.DateTimeFormat.supportedLocalesOf(locale)[0]];`)).toMatchObject({ok:true,returnValue:[
    'gregory','h23','arab','islamic-rgsa','en-u-attr-ca-islamic-rgsa-hc-h23-nu-arab-x-ca-islamic',
    'en-u-attr-ca-islamic-rgsa-hc-h23-nu-arab-x-ca-islamic'
  ]});
});

it.each(['islamic','islamic-rgsa'])("uses the same %s selection for Date, Temporal and formatter methods",async calendar=>{
  const source=`const calendar=${JSON.stringify(calendar)},options={timeZone:'UTC',year:'numeric',month:'long',day:'numeric'};
    const a=new Intl.DateTimeFormat('en',options),b=new Intl.DateTimeFormat('en-u-ca-'+calendar,{...options,calendar});
    const instant=new Temporal.Instant(0n),date=new Temporal.PlainDate(1970,1,1),plain=new Temporal.PlainDateTime(1970,1,1);
    return [a.format(0)===b.format(0),a.format(instant)===b.format(instant),a.format(date)===b.format(date),
      new Date(0).toLocaleString('en',options)===new Date(0).toLocaleString('en-u-ca-'+calendar,{...options,calendar}),
      ...[instant,date,plain].map(value=>value.toLocaleString('en',options)===value.toLocaleString('en-u-ca-'+calendar,{...options,calendar}))];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,true,true,true,true,true,true]});
});

it("retains calendar conversion and later option reads across repeated checkpoints",async()=>{
  const source=`let calls=0,years=0;const f=new Intl.DateTimeFormat('en-u-ca-hebrew',{calendar:{toString(){calls++;mark();return 'islamic-rgsa'}},
    get year(){years++;return 'numeric'},timeZone:'UTC'});await 0;return [f.resolvedOptions().calendar,calls,years];`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await entered.promise;
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:['hebrew',1,1]});}
  for(let cycle=0;cycle<2;cycle++){
    const next=run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated calendar conversion');},'re-issue')}});
    snapshot=JSON.parse(await dump(next));expect(await next).toMatchObject({ok:true,returnValue:['hebrew',1,1]});
  }
});

it.each(['islamic','islamic-rgsa'])("preserves an already-created %s formatter in older snapshots",calendar=>{
  const source='return 0',requestedOptions={calendar,timeZone:'UTC',hour:'numeric',hour12:false};
  const value=createSandboxDateTimeFormat('en',{calendar,timeZone:'UTC',hour:'2-digit',hourCycle:'h23'},true,requestedOptions);
  const saved=serialize({source,currentAstNodeId:1,scopeChain:[{id:'module',bindings:{value}}],callStack:[],pendingPromises:[],moduleBindings:{}});
  const restored=restore(JSON.parse(JSON.stringify(saved)),{source}).currentScope.lookup('value').value;
  expect(dateTimeFormatState(restored).options).toEqual(dateTimeFormatState(value).options);
  expect(dateTimeFormatState(restored).options.calendar).toBe(calendar);
});
