import {expect,it} from 'vitest';
import {Budget,dump,run} from '../../index.js';

it.each(['ADP','AFA','DEM','CHE','CHW','XTS','XXX','USD'])('enumerates currency %s recognized by DisplayNames',async(currency)=>{
 expect(await run(`const currency=${JSON.stringify(currency)};return [typeof new Intl.DisplayNames('en',{type:'currency',fallback:'none'}).of(currency),Intl.supportedValuesOf('currency').includes(currency)];`)).toMatchObject({ok:true,returnValue:['string',true]});
});

it('returns sorted unique fresh realm arrays of supported currency codes',async()=>{
 expect(await run(`const a=Intl.supportedValuesOf('currency'),b=Intl.supportedValuesOf('currency');a.push('ZZZ');const names=new Intl.DisplayNames('en',{type:'currency',fallback:'none'});return [b.every(code=>typeof names.of(code)==='string'),b.join()===b.slice().sort().join(),new Set(b).size===b.length,b.includes('ZZZ'),Object.getPrototypeOf(b)===Array.prototype];`)).toMatchObject({ok:true,returnValue:[true,true,true,false,true]});
});

it('accounts for supplemental currencies in the array budget',async()=>{
 await expect(run(`return Intl.supportedValuesOf('currency');`,{budget:new Budget({arrayLength:200})})).rejects.toMatchObject({budget:'arrayLength'});
});

it('retains currency key conversion across one-step checkpoints',async()=>{
 const source=`let calls=0;await 0;const values=Intl.supportedValuesOf({toString(){calls++;return 'currency'}});return [values[0],calls]`;
 const initial=run(source),expected={ok:true,returnValue:['ADP',1]};
 let snapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
