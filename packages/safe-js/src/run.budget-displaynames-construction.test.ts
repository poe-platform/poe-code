import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['locales',`const f=new Intl.DisplayNames([{toString(){calls++;return 'en'}}],{type:'currency'});return [f.resolvedOptions().locale,calls]`,['en',1]],
 ['options',`const f=new Intl.DisplayNames('en',{get type(){calls++;return {toString(){calls++;return 'currency'}}}});return [f.resolvedOptions().type,calls]`,['currency',2]]
] as const)('retains DisplayNames construction %s across one-step checkpoints',async(_name,body,returnValue)=>{
 const source=`let calls=0;await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['derived constructor',`class F extends Intl.DisplayNames{}const f=new F('en',{type:'currency'});return [f instanceof F,f instanceof Intl.DisplayNames,f.resolvedOptions().type]`,[true,true,'currency']],
 ['prototype lookup',`let calls=0;const p=Object.create(Intl.DisplayNames.prototype);const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){calls++;return p}return t[k]}});const f=Reflect.construct(Intl.DisplayNames,['en',{type:'currency'}],C);return [f.resolvedOptions().type,calls,Object.getPrototypeOf(f)===p]`,['currency',1,true]],
 ['prototype capture',`let calls=0;function C(){}const p=C.prototype;const f=Reflect.construct(Intl.DisplayNames,[[{toString(){calls++;C.prototype={};return 'en'}}],{type:'currency'}],C);return [Object.getPrototypeOf(f)===p,calls]`,[true,1]],
 ['primitive prototype fallback',`function C(){}C.prototype=7;const f=Reflect.construct(Intl.DisplayNames,['en',{type:'currency'}],C);return Object.getPrototypeOf(f)===Intl.DisplayNames.prototype`,true],
 ['abrupt option',`const reason={};let calls=0;try{new Intl.DisplayNames('en',{get type(){calls++;throw reason},get fallback(){calls+=10}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['invalid type before later getter',`let calls=0;try{new Intl.DisplayNames('en',{type:'bad',get fallback(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['missing type before later getter',`let calls=0;try{new Intl.DisplayNames('en',{get fallback(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['required new',`let calls=0;try{Intl.DisplayNames({toString(){calls++;return 'en'}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['required options',`try{new Intl.DisplayNames('en')}catch(e){return e.name}`,'TypeError'],
 ['bound constructor',`const F=Intl.DisplayNames.bind(null,'en',{type:'currency'});return new F().of('USD')`,'US Dollar']
] as const)('retains DisplayNames %s across checkpoints',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('restores DisplayNames installation independently without repeating locale reads',async()=>{
 const source=`let calls=0;await 0;const list={get length(){calls++;return 1},0:'en'};const f=new Intl.DisplayNames(list,{type:'currency'});return [f.resolvedOptions().type,calls]`,initial=run(source),expected={ok:true,returnValue:['currency',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.DisplayNames.create'&&heap[f.state.id].entries.phase==='install');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  for(const key of ['result','prototype','lookup']){
   const invalid=JSON.parse(JSON.stringify(snapshot));delete invalid.heap[frame.state.id].entries[key];
   await expect(run(source,{snapshot:invalid})).rejects.toThrow();
  }
  return;
 }
 throw new Error('No DisplayNames installation checkpoint');
});
