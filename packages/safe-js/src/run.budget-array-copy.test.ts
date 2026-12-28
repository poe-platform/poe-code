import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['toReversed',`a.toReversed()`,[3,2,1]],
 ['toSpliced',`a.toSpliced(1,1,4,5)`,[1,4,5,3]],
 ['with',`a.with(-1,4)`,[1,2,4]]
] as const)('retains Array.%s copy progress across one-step checkpoints',async(_name,expression,value)=>{
 const source=`const a=[1,2,3];await 0;return [${expression},a]`,initial=run(source),expected={ok:true,returnValue:[value,[1,2,3]]};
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
 ['reversed holes',`const a=[,2],b=a.toReversed();return [b,1 in b,0 in a]`,[[2,undefined],true,false]],
 ['spliced holes',`const a=[,2],b=a.toSpliced(1,1);return [b,0 in b,0 in a]`,[[undefined],true,false]],
 ['replaced holes',`const a=[,2],b=a.with(1,3);return [b,0 in b,0 in a]`,[[undefined,3],true,false]],
 ['skipped replacement getter',`const a=[1,2];Object.defineProperty(a,0,{get(){throw 'unused'}});return a.with(0,3)`,[3,2]],
 ['skipped deletion getter',`const a=[1,2];Object.defineProperty(a,0,{get(){throw 'unused'}});return a.toSpliced(0,1)`,[2]],
 ['reverse getter order',`let log='';const a={length:2,get 0(){log+='0';return 1},get 1(){log+='1';return 2}};return [Array.prototype.toReversed.call(a),log]`,[[2,1],'10']],
 ['replacement index conversion',`let calls=0;const a=[1,2];const b=a.with({valueOf(){calls++;return -1}},3);return [b,a,calls]`,[[1,3],[1,2],1]],
 ['splice conversions',`let calls=0;const a=[1,2];const b=a.toSpliced({valueOf(){calls++;return 1}},{valueOf(){calls++;return 1}},3);return [b,a,calls]`,[[1,3],[1,2],2]],
 ['invalid replacement before getter',`let calls=0;const a={length:1,get 0(){calls++;return 1}};try{Array.prototype.with.call(a,2,3)}catch(e){return [e.name,calls]}`,['RangeError',0]]
] as const)('retains array copy %s across slices',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a partially copied array without repeating getters',async()=>{
 const source=`let log='';const a={length:2,get 0(){log+='0';return 1},get 1(){log+='1';return 2}};await 0;return [Array.prototype.toReversed.call(a),log]`,initial=run(source),expected={ok:true,returnValue:[[2,1],'10']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Array.toReversed'&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No partial array copy checkpoint');
});
