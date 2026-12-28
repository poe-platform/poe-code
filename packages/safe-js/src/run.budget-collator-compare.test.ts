import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['input conversions',`return [compare({toString(){log+='a';return 'alpha'}},{toString(){log+='b';return 'beta'}})<0,log]`,[true,'ab']],
 ['string work',`return compare('alpha','beta')<0`,true]
] as const)('retains Collator compare %s across checkpoints',async(_name,body,returnValue)=>{
 const source=`const compare=new Intl.Collator('en').compare;let log='';await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['exotic conversion',`const result=compare({[Symbol.toPrimitive](hint){log+=hint;return 'a'}},'b');return [result<0,log]`,[true,'string']],
 ['fallback conversion',`const result=compare({toString(){log+='s';return {}},valueOf(){log+='v';return 'a'}},'b');return [result<0,log]`,[true,'sv']],
 ['abrupt first input',`const reason={};try{compare({toString(){log+='a';throw reason}},{toString(){log+='b';return 'b'}})}catch(e){return [e===reason,log]}`,[true,'a']],
 ['abrupt second input',`const reason={};try{compare({toString(){log+='a';return 'a'}},{toString(){log+='b';throw reason}})}catch(e){return [e===reason,log]}`,[true,'ab']],
 ['symbol rejection',`try{compare(Symbol(),{toString(){log+='b';return 'b'}})}catch(e){return [e.name,log]}`,['TypeError','']],
 ['indirect invocation',`return compare.call(null,'a','b')<0`,true],
 ['promise callback',`return (await Promise.resolve('b').then(compare.bind(null,'a')))<0`,true],
 ['sort callback',`return ['b','a'].sort(compare)`,['a','b']],
 ['default inputs',`return compare()`,0]
] as const)('retains Collator compare %s across slices',async(_name,body,returnValue)=>{
 const source=`const compare=new Intl.Collator('en').compare;let log='';await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a comparison scan without repeating input conversions',async()=>{
 const source=`const compare=new Intl.Collator('en').compare;let log='';await 0;return [compare({toString(){log+='a';return 'alpha'}},{toString(){log+='b';return 'beta'}})<0,log]`;
 const initial=run(source),expected={ok:true,returnValue:[true,'ab']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.Collator.compare'&&heap[f.state.id].entries.index===2);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  heap[frame.state.id].entries.cursor=10;await expect(run(source,{snapshot})).rejects.toThrow('Invalid Collator comparison cursor');return;
 }
 throw new Error('No Collator comparison scan checkpoint');
});
