import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';
it.each(['Collator','DateTimeFormat','DisplayNames','DurationFormat','ListFormat','NumberFormat','PluralRules','RelativeTimeFormat','Segmenter'])('retains %s supportedLocalesOf conversion across checkpoints',async(name)=>{
 const source=`let calls=0;await 0;const result=Intl.${name}.supportedLocalesOf([{toString(){calls++;return 'en'}}]);return [result,calls];`;
 const expected={ok:true,returnValue:[['en'],1]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['matcher conversion',`const result=Intl.DateTimeFormat.supportedLocalesOf({get length(){log+='l';return 1},get 0(){log+='v';return {toString(){log+='s';return 'en'}}}},{get localeMatcher(){log+='m';return {toString(){log+='c';return 'lookup'}}}});return [result,log];`,[['en'],'lvsmc']],
 ['invalid matcher',`try{Intl.DateTimeFormat.supportedLocalesOf('en',{get localeMatcher(){log+='m';return {toString(){log+='c';return 'invalid'}}}})}catch(e){return [e.name,log]}`,['RangeError','mc']],
 ['abrupt identity',`const reason={};try{Intl.DateTimeFormat.supportedLocalesOf('en',{get localeMatcher(){log+='m';throw reason}})}catch(e){return [e===reason,log]}`,[true,'m']],
 ['invalid locale before options',`try{Intl.DateTimeFormat.supportedLocalesOf(['invalid_locale'],{get localeMatcher(){log+='m'}})}catch(e){return [e.name,log]}`,['RangeError','']],
 ['empty locales options',`const result=Intl.DateTimeFormat.supportedLocalesOf(undefined,{get localeMatcher(){log+='m';return 'lookup'}});return [result,log];`,[[],'m']],
 ['indirect detached method',`const method=Intl.DateTimeFormat.supportedLocalesOf.bind(null);return [method(['en']),log];`,[['en'],'']]
] as const)('retains supportedLocalesOf %s across slices',async(_name,body,returnValue)=>{
 const source=`let log='';await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<150;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
it('independently restores matcher conversion without repeating locale getters',async()=>{
 const source=`let log='';await 0;const result=Intl.DateTimeFormat.supportedLocalesOf({get length(){log+='l';return 1},get 0(){log+='v';return 'en'}},{get localeMatcher(){log+='m';return {toString(){log+='c';return 'lookup'}}}});return [result,log];`;
 const initial=run(source),expected={ok:true,returnValue:[['en'],'lvmc']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.DateTimeFormat.supportedLocalesOf'&&heap[f.state.id].entries.phase==='convert');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  heap[frame.state.id].entries.phase='invalid';await expect(run(source,{snapshot})).rejects.toThrow('Invalid supported locales phase');return;
 }
 throw new Error('No matcher checkpoint');
});
