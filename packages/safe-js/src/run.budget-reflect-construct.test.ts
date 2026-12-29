import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['ordinary constructor',`let log='';function C(x){log+='c';this.x=x}await 0;const p=Reflect.construct(C,[7]);return [p.x,log]`,[7,'c']],
 ['nested proxy constructor',`let log='';function C(x){log+='c';this.x=x}const P=new Proxy(C,{construct(t,a,n){log+='p';return Reflect.construct(t,a,n)}});await 0;const p=new P(7);return [p.x,log]`,[7,'pc']],
 ['array-like arguments',`let log='';function C(x){log+='c';this.x=x}const a={get length(){log+='l';return 1},get 0(){log+='v';return 7}};await 0;const p=Reflect.construct(C,a);return [p.x,log]`,[7,'lvc']]
] as const)('retains Reflect.construct %s across one-step checkpoints',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<150;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
