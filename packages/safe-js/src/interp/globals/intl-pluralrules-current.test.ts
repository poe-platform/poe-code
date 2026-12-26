import {expect,it} from "vitest";
import {run,dump,declareHostOperation} from "../../index.js";

it.each(["standard","scientific","engineering","compact"])("resolves current PluralRules %s notation",async notation=>{
  const result=await run(`const o=new Intl.PluralRules('en',{notation:'${notation}'}).resolvedOptions();return [o.notation,o.compactDisplay,Object.keys(o)]`);
  expect(result).toMatchObject({ok:true,returnValue:[notation,notation==='compact'?'short':undefined,
    ['locale','type','notation',...(notation==='compact'?['compactDisplay']:[]),'minimumIntegerDigits','minimumFractionDigits','maximumFractionDigits',
      ...(notation==='compact'?['minimumSignificantDigits','maximumSignificantDigits']:[]),'pluralCategories','roundingIncrement','roundingMode','roundingPriority','trailingZeroDisplay']]});
});

it("reads both notation options before digit options",async()=>{
  expect(await run(`const events=[];new Intl.PluralRules('en',{get type(){events.push('type')},get notation(){events.push('notation');return {toString(){events.push('coerce');return 'standard'}}},get compactDisplay(){events.push('compactDisplay');return 'long'},get minimumIntegerDigits(){events.push('digits')}});return events`))
    .toMatchObject({ok:true,returnValue:['type','notation','coerce','compactDisplay','digits']});
});

it.each(["notation","compactDisplay"])("validates %s even with standard notation",async key=>{
  expect(await run(`try{new Intl.PluralRules('en',{${key}:'invalid',get minimumIntegerDigits(){throw 'too late'}})}catch(error){return error.name}`))
    .toMatchObject({ok:true,returnValue:'RangeError'});
});

it("uses compact digit defaults",async()=>{
  expect(await run(`const p=new Intl.PluralRules('en',{notation:'compact'});const o=p.resolvedOptions();return [o.minimumFractionDigits,o.maximumFractionDigits,o.minimumSignificantDigits,o.maximumSignificantDigits,o.roundingPriority,p.select(1.01)]`))
    .toMatchObject({ok:true,returnValue:[0,0,1,2,'morePrecision','one']});
});

it.each(["scientific","engineering","compact"])("retains plural exponent operands for %s",async notation=>{
  expect(await run(`const p=new Intl.PluralRules('fr',{notation:'${notation}',maximumFractionDigits:3});return [p.select(1100000),p.selectRange(1100000,1200000),p.select(1100)]`))
    .toMatchObject({ok:true,returnValue:['many','many','other']});
});

it.each(["standard","scientific","engineering","compact"])("restores %s plural options and selections",async notation=>{
  const source=`const p=new Intl.PluralRules('fr',{notation:'${notation}',compactDisplay:'long'});await wait();const o=p.resolvedOptions();return [o.notation,o.compactDisplay,p.select(1100000)]`;
  let snapshot;
  for(let cycle=0;cycle<3;cycle++){
    let finish!:()=>void;
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation(()=>new Promise<void>(resolve=>{finish=resolve;}),'re-issue')}});
    try{snapshot=JSON.parse(await dump(execution));}
    finally{finish();expect(await execution).toMatchObject({ok:true,returnValue:[notation,notation==='compact'?'long':undefined,notation==='standard'?'other':'many']});}
  }
});

it("keeps earlier snapshots with implicit standard notation",async()=>{
  const source="const p=new Intl.PluralRules('en');await wait();return [p.resolvedOptions().notation,p.select(1)]";
  let finish!:()=>void;
  const original=run(source,{bindings:{wait:declareHostOperation(()=>new Promise<void>(resolve=>{finish=resolve;}),'re-issue')}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}
  finally{finish();await original;}
  const value=Object.values(snapshot.heap).find((node:any)=>node.kind==='guest-pluralrules') as any;
  delete value.options.notation;
  expect(await run(source,{snapshot,bindings:{wait:declareHostOperation(()=>undefined,'re-issue')}}))
    .toMatchObject({ok:true,returnValue:['standard','one']});
});

it.each(["scientific","engineering","compact"])("computes %s magnitude from rounded exact decimal text",async notation=>{
  expect(await run(`const p=new Intl.PluralRules('fr',{notation:'${notation}',minimumIntegerDigits:10,maximumFractionDigits:0});return [p.select('999999.9'),p.select('-999999.9'),p.select('999.9')]`))
    .toMatchObject({ok:true,returnValue:['many','many','other']});
});

it.each(["0x3e8","0X3E8","0o1750","0O1750","0b1111101000","0B1111101000"])("selects the exact nondecimal numeric string %s",async text=>{
  expect(await run(`const p=new Intl.PluralRules('fr');return [p.select('${text}'),p.selectRange('${text}','${text}')]`))
    .toMatchObject({ok:true,returnValue:['other','other']});
});

it("retains nondecimal integer precision beyond Number's exact range",async()=>{
  expect(await run(`const p=new Intl.PluralRules('ru');return [p.select('0x20000000000009'),p.select('9007199254741001')]`))
    .toMatchObject({ok:true,returnValue:['one','one']});
});
