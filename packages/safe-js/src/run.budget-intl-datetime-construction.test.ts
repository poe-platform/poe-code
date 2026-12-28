import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['locale coercion',`let calls=0;const locales=[{toString(){calls++;return 'en-US'}}];const f=new Intl.DateTimeFormat(locales,{year:'numeric',timeZone:'UTC'});return [f.format(0),calls];`,['1970',1],3],
 ['option coercion',`let log='';const f=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',get year(){log+='g';return {toString(){log+='s';return 'numeric'}}}});return [f.format(0),log];`,['1970','gs'],3],
 ['derived constructor',`class F extends Intl.DateTimeFormat{}const f=new F('en-US',{year:'numeric',timeZone:'UTC'});return [f instanceof F,f instanceof Intl.DateTimeFormat,f.format(0)];`,[true,true,'1970'],3],
 ['prototype lookup',`let calls=0;const p=Object.create(Intl.DateTimeFormat.prototype);const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){calls++;return p}return t[k]}});const f=Reflect.construct(Intl.DateTimeFormat,['en-US',{year:'numeric',timeZone:'UTC'}],C);return [f.format(0),calls,Object.getPrototypeOf(f)===p];`,['1970',1,true],3],
 ['prototype capture order',`let log='';const C=function(){};const p=C.prototype;const f=Reflect.construct(Intl.DateTimeFormat,[[{toString(){log+='l';C.prototype={};return 'en'}}]],C);return [Object.getPrototypeOf(f)===p,log];`,[true,'l'],3],
 ['primitive prototype fallback',`function C(){}C.prototype=7;const f=Reflect.construct(Intl.DateTimeFormat,['en'],C);return Object.getPrototypeOf(f)===Intl.DateTimeFormat.prototype;`,true,3],
 ['abrupt option',`const reason={};let calls=0;try{new Intl.DateTimeFormat('en',{get calendar(){calls++;throw reason},get year(){calls+=10}})}catch(e){return [e===reason,calls]}`,[true,1],3],
 ['invalid options',`try{new Intl.DateTimeFormat('en',null)}catch(e){return e.name}`,'TypeError',1],
 ['bound constructor',`const F=Intl.DateTimeFormat.bind(null,'en-US',{year:'numeric',timeZone:'UTC'});return new F().format(0);`,'1970',3],
 ['promise callback',`const f=await Promise.resolve('en-US').then(Intl.DateTimeFormat);return f.resolvedOptions().locale;`,'en-US',3],
 ['constructor',`return new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'UTC'}).format(0);`,'1970',1],
 ['function call',`return Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'UTC'}).format(0);`,'1970',1]
] as const)('retains DateTimeFormat %s across checkpoints',async(_name,source,returnValue,maxSteps)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue});
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<200;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue});
});

it('restores prototype installation independently without repeating locale reads',async()=>{
 const source=`let calls=0;const list={get length(){calls++;return 1},0:'en-US'};const f=new Intl.DateTimeFormat(list,{year:'numeric',timeZone:'UTC'});return [f.format(0),calls];`;
 let snapshot:RunSnapshot|undefined;
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot!.heap as Record<string,any>;
  const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Intl.DateTimeFormat.create'&&heap[node.state.id].entries.phase==='install');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['1970',1]});
  for(const key of ['result','prototype','lookup']){
   const invalid=JSON.parse(JSON.stringify(snapshot));
   delete invalid.heap[frame.state.id].entries[key];
   await expect(run(source,{snapshot:invalid})).rejects.toThrow();
  }
  return;
 }
 throw new Error('No DateTimeFormat installation checkpoint');
});
