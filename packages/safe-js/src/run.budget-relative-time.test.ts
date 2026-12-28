import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['format','formatToParts'] as const)('retains RelativeTimeFormat.%s conversion and scan across one-step checkpoints',async(method)=>{
 const source=`const f=new Intl.RelativeTimeFormat('en');let calls=0;await 0;const result=f.${method}({valueOf(){calls++;return -2}},{toString(){calls++;return 'day'}});return [${method==='format'?'result':'result.map(p=>p.value).join(\'\')'},calls]`,initial=run(source),expected={ok:true,returnValue:['2 days ago',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<150;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['number conversion precedes unit',`let log='';const value={valueOf(){log+='v';return 2}},unit={toString(){log+='u';return 'days'}};await 0;return [f.format(value,unit),log]`,['in 2 days','vu']],
 ['unit conversion after NaN',`let log='';const unit={toString(){log+='u';return 'day'}};await 0;try{f.format(NaN,unit)}catch(e){return [e.name,log]}`,['RangeError','u']],
 ['infinity survives unit scan',`await 0;try{f.format(Infinity,'days')}catch(e){return e.name}`,'RangeError'],
 ['negative zero survives unit scan',`await 0;return f.format(-0,'day')`,'0 days ago'],
 ['replaced number hook',`let calls=0;const value={get valueOf(){calls++;Object.defineProperty(this,'valueOf',{value(){throw 'repeat'}});return function(){calls++;return 1}}};await 0;return [f.format(value,'day'),calls]`,['in 1 day',2]],
 ['returned Symbol unit',`let calls=0;const unit={toString(){calls++;return Symbol()}};await 0;try{f.format(1,unit)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['thrown number identity',`const marker={};const value={valueOf(){throw marker}};const unit={toString(){throw 'late'}};await 0;try{f.format(value,unit)}catch(e){return e===marker}`,true],
 ['invalid receiver before arguments',`let calls=0;const value={valueOf(){calls++;return 1}};await 0;try{f.format.call({},value,'day')}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['parts retain type and unit',`await 0;return f.formatToParts(-2,'day')`,[{type:'integer',value:'2',unit:'day'},{type:'literal',value:' days ago'}]],
 ['invalid unit after conversion',`let calls=0;const unit={toString(){calls++;return 'invalid'}};await 0;try{f.formatToParts(1,unit)}catch(e){return [e.name,calls]}`,['RangeError',1]]
] as const)('retains relative time %s across slices',async(_name,body,returnValue)=>{
 const source=`const f=new Intl.RelativeTimeFormat('en');${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores completed relative time conversions',async()=>{
 const source=`const f=new Intl.RelativeTimeFormat('en');let calls=0;await 0;return [f.format({valueOf(){calls++;return -2}},{toString(){calls++;return 'days'}}),calls]`,initial=run(source),expected={ok:true,returnValue:['2 days ago',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.RelativeTimeFormat.format'&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No relative time scan checkpoint');
});
