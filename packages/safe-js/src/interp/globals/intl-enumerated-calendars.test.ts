import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "../../index.js";

const calendars=["buddhist","chinese","coptic","dangi","ethioaa","ethiopic","gregory","hebrew","indian",
  "islamic-civil","islamic-tbla","islamic-umalqura","iso8601","japanese","persian","roc"];

it("enumerates exactly the current standard's calendar types in a fresh array",async()=>{
  expect(await run(`const first=Intl.supportedValuesOf('calendar'),second=Intl.supportedValuesOf('calendar');
    first.push('changed');return [second,first!==second,Object.getPrototypeOf(second)===Array.prototype];`))
    .toMatchObject({ok:true,returnValue:[calendars,true,true]});
});

it("retains the key conversion across repeated calendar enumeration checkpoints",async()=>{
  const source=`const trace=[];const result=Intl.supportedValuesOf({[Symbol.toPrimitive](hint){trace.push(hint);mark();return 'calendar'}});return [result,trace]`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  let snapshot;
  await entered.promise;
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[calendars,['string']]});}
  for(let cycle=0;cycle<2;cycle++){
    const restored=run(source,{snapshot,budget:new Budget({maxSteps:1}),bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated calendar key");},"re-issue")}});
    await expect(restored).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(restored,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated calendar key");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[calendars,['string']]});
});

it("applies the array budget to the supported calendar list",async()=>{
  await expect(run(`return Intl.supportedValuesOf('calendar');`,{budget:new Budget({arrayLength:15})})).rejects.toMatchObject({budget:'arrayLength'});
  expect(await run(`return Intl.supportedValuesOf('calendar');`,{budget:new Budget({arrayLength:16})})).toMatchObject({ok:true,returnValue:calendars});
});

it("filters unavailable regional calendars while retaining explicit locale keywords",async()=>{
  expect(await run(`return ['ar-EG','ar-SA','fa','en-u-ca-islamic','en-u-ca-islamic-rgsa','en-u-ca-unknown']
    .map(tag=>new Intl.Locale(tag).getCalendars());`)).toMatchObject({ok:true,returnValue:[
    ['gregory','coptic','islamic-civil','islamic-tbla'],['gregory','islamic-umalqura'],
    ['persian','gregory','islamic-civil','islamic-tbla'],['islamic'],['islamic-rgsa'],['unknown']
  ]});
});

it("keeps regional calendar filtering and keyword priority after restore",async()=>{
  const source=`const regional=new Intl.Locale('ar-SA'),explicit=new Intl.Locale('en-u-ca-islamic-rgsa');
    await 0;return [regional.getCalendars(),explicit.getCalendars()];`;
  const expected={ok:true,returnValue:[['gregory','islamic-umalqura'],['islamic-rgsa']]};
  const first=run(source);let snapshot=JSON.parse(await dump(first));expect(await first).toMatchObject(expected);
  for(let cycle=0;cycle<2;cycle++){
    const next=run(source,{snapshot});snapshot=JSON.parse(await dump(next));expect(await next).toMatchObject(expected);
  }
});
