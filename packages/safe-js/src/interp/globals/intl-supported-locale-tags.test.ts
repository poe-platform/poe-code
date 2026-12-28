import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from '../../index.js';

it.each(['Collator','DateTimeFormat','DisplayNames','DurationFormat','ListFormat','NumberFormat','PluralRules','RelativeTimeFormat','Segmenter'])('preserves canonical requested tags in %s supportedLocalesOf',async(name)=>{
 const requested=['en-u-ca-yes','en-u-ca','en-u-nu-yes','en-u-zz-yes'];
 expect(await run(`const input=${JSON.stringify(requested)};return ['lookup','best fit'].map(localeMatcher=>Intl.${name}.supportedLocalesOf(input,{localeMatcher}));`))
 .toMatchObject({ok:true,returnValue:[requested,requested]});
});
it('deduplicates canonical input tags while preserving distinct extensions and order',async()=>{
 expect(await run(`return Intl.DateTimeFormat.supportedLocalesOf(['EN-u-ca-yes','en-u-ca','en-u-ca-yes','zz-u-ca-yes','en-u-kn-yes','en-u-kn-true'],{localeMatcher:'lookup'});`))
 .toMatchObject({ok:true,returnValue:['en-u-ca-yes','en-u-ca','en-u-kn']});
});
it('preserves transformed and private extensions around Unicode keywords',async()=>{
 const tag='en-t-en-us-u-ca-yes-x-private';
 expect(await run(`return Intl.DateTimeFormat.supportedLocalesOf(${JSON.stringify(tag)});`))
 .toMatchObject({ok:true,returnValue:[tag]});
});

it('preserves distinct canonical tags and getter counts across checkpoints',async()=>{
 const source=`let calls=0;const input=[{toString(){calls++;return 'en-u-ca-yes'}},'en-u-ca'];await 0;const result=Intl.DateTimeFormat.supportedLocalesOf(input,{get localeMatcher(){calls++;return 'lookup'}});return [result,calls];`;
 const expected={ok:true,returnValue:[['en-u-ca-yes','en-u-ca'],2]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
