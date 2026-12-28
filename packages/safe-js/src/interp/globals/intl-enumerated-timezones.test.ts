import {expect,it} from 'vitest';
import {run} from '../../index.js';

it.each(['UTC',...Array.from({length:12},(_,i)=>`Etc/GMT+${i+1}`),...Array.from({length:14},(_,i)=>`Etc/GMT-${i+1}`)])('enumerates primary non-continental timezone %s',async(zone)=>{
 expect(await run(`const zone=${JSON.stringify(zone)};return [Intl.supportedValuesOf('timeZone').includes(zone),new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone];`)).toMatchObject({ok:true,returnValue:[true,zone]});
});

it('returns sorted unique primary names and independent arrays',async()=>{
 expect(await run(`const a=Intl.supportedValuesOf('timeZone');const b=Intl.supportedValuesOf('timeZone');a.push('test');return [b.includes('UTC'),b.includes('Etc/GMT'),b.includes('Etc/UTC'),b.includes('GMT'),b.includes('test'),b.join()===b.slice().sort().join(),new Set(b).size===b.length];`)).toMatchObject({ok:true,returnValue:[true,false,false,false,false,true,true]});
});

it('retains timezone key conversion through one-step checkpoints',async()=>{
 const {Budget,dump}=await import('../../index.js');
 const source=`let calls=0;await 0;const zones=Intl.supportedValuesOf({toString(){calls++;return 'timeZone'}});return [zones[zones.length-1],calls];`;
 const initial=run(source),expected={ok:true,returnValue:['UTC',1]};
 let snapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<110;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
