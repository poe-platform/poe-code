import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from '../../index.js';

it.each([
 ['short','987 公里/小時'],
 ['narrow','987公里/小時'],
 ['long','每小時 987 公里']
])('preserves the Traditional Chinese script in %s unit formatting',async(unitDisplay,expected)=>{
 const source=`const f=new Intl.NumberFormat('zh-TW',{style:'unit',unit:'kilometer-per-hour',unitDisplay:${JSON.stringify(unitDisplay)}});return [f.format(987),f.formatToParts(987).map(p=>p.value).join(''),f.resolvedOptions().locale]`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[expected,expected,'zh-TW']});
});

it.each([
 ['en-AU-posix',{style:'unit',unit:'kilometer-per-hour',unitDisplay:'long'},'987 kilometres per hour'],
 ['de-CH-posix',{style:'currency',currency:'CHF',currencyDisplay:'name'},'987.00 Schweizer Franken'],
 ['pt-PT-posix',{style:'currency',currency:'EUR',currencyDisplay:'name'},'987,00 euros']
] as const)('preserves region data with variants in %s',async(locale,options,expected)=>{
 expect(await run(`return new Intl.NumberFormat(${JSON.stringify(locale)},${JSON.stringify(options)}).format(987)`))
  .toMatchObject({ok:true,returnValue:expected});
});

it('keeps numbering systems independent of prior regional formatter construction',async()=>{
 expect(await run(`const options={style:'unit',unit:'kilometer-per-hour',unitDisplay:'long'};const first=new Intl.NumberFormat('en-AU-posix',options);new Intl.NumberFormat('en-AU',options);const second=new Intl.NumberFormat('en-AU-posix',{...options,numberingSystem:'arab'});return [first.format(987),second.format(987),second.resolvedOptions().numberingSystem]`))
  .toMatchObject({ok:true,returnValue:['987 kilometres per hour','٩٨٧ kilometres per hour','arab']});
});

it.each([
 ['zh-Hant','每小時 987 公里'],
 ['zh-Hant-TW','每小時 987 公里'],
 ['zh-HK','每小時 987 公里'],
 ['zh-MO','每小時 987 公里'],
 ['zh-CN','每小时987公里'],
 ['zh-Hans','每小时987公里'],
 ['sr-ME','987 kilometara na sat'],
 ['sr-Latn','987 kilometara na sat'],
 ['en-AU','987 kilometres per hour'],
 ['zh-TW-u-nu-hanidec','每小時 九八七 公里']
])('selects script and region data for %s without changing its resolved locale',async(locale,expected)=>{
 const source=`const f=new Intl.NumberFormat(${JSON.stringify(locale)},{style:'unit',unit:'kilometer-per-hour',unitDisplay:'long'});return [f.format(987),f.resolvedOptions().locale]`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[expected,locale]});
});

it('preserves locale selection through independent restores and formatting checkpoints',async()=>{
 const source=`const f=new Intl.NumberFormat('zh-TW',{style:'unit',unit:'kilometer-per-hour'});await 0;return [f.format(987),f.formatRange(1,2),f.formatRangeToParts(1,2).map(p=>p.value).join(''),f.resolvedOptions().locale]`,initial=run(source);
 const expected={ok:true,returnValue:['987 公里/小時','1-2 公里/小時','1-2 公里/小時','zh-TW']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:8})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
