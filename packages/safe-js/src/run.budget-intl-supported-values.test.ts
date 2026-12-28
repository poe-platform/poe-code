import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it('retains supportedValuesOf key conversion across checkpoints',async()=>{
 const source=`let calls=0;await 0;const result=Intl.supportedValuesOf({toString(){calls++;return 'unit'}});return [result.length>0,calls];`;
 const expected={ok:true,returnValue:[true,1]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<90;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['invalid key', `try{Intl.supportedValuesOf({toString(){log+='s';return 'invalid'}})}catch(e){return [e.name,log]}`, ['RangeError','s']],
 ['abrupt identity', `const reason={};try{Intl.supportedValuesOf({get toString(){log+='g';throw reason}})}catch(e){return [e===reason,log]}`, [true,'g']],
 ['exotic conversion', `const result=Intl.supportedValuesOf({[Symbol.toPrimitive](hint){log+=hint;return 'unit'}});return [result.length>0,log]`, [true,'string']],
 ['fallback conversion', `const result=Intl.supportedValuesOf({toString(){log+='s';return {}},valueOf(){log+='v';return 'unit'}});return [result.length>0,log]`, [true,'sv']],
 ['symbol rejection', `try{Intl.supportedValuesOf(Symbol())}catch(e){return [e.name,log]}`, ['TypeError','']],
 ['indirect call', `const result=Intl.supportedValuesOf.call(null,{toString(){log+='s';return 'unit'}});return [result.length>0,log]`, [true,'s']],
 ['promise callback', `const result=await Promise.resolve({toString(){log+='s';return 'unit'}}).then(Intl.supportedValuesOf);return [result.length>0,log]`, [true,'s']],
 ['nested conversion', `const result=Intl.supportedValuesOf({toString(){log+='o';Intl.supportedValuesOf({toString(){log+='i';return 'unit'}});return 'unit'}});return [result.length>0,log]`, [true,'oi']]
] as const)('retains supportedValuesOf %s across slices',async(_name,body,returnValue)=>{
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

it('independently restores a supportedValuesOf scan without repeating conversion',async()=>{
 const source=`let calls=0;await 0;const result=Intl.supportedValuesOf({toString(){calls++;return 'unit'}});return [result.length>0,calls];`;
 const initial=run(source),expected={ok:true,returnValue:[true,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<90;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.supportedValuesOf'&&heap[f.state.id].entries.phase==='scan');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  heap[frame.state.id].entries.index=5;await expect(run(source,{snapshot})).rejects.toThrow('Invalid supported values scan');return;
 }
 throw new Error('No supported values scan checkpoint');
});
