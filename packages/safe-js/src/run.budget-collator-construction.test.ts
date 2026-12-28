import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['new Intl.Collator','Intl.Collator'])('retains %s construction across slices',async(constructor)=>{
 const source=`let log='';await 0;const result=${constructor}([{toString(){log+='l';return 'en'}}],{get sensitivity(){log+='s';return {toString(){log+='v';return 'base'}}}});return [result.resolvedOptions().sensitivity,log]`;
 const initial=run(source),expected={ok:true,returnValue:['base','lsv']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<170;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['derived constructor',`class F extends Intl.Collator{}const f=new F('en',{sensitivity:'base'});return [f instanceof F,f instanceof Intl.Collator,f.resolvedOptions().sensitivity];`,[true,true,'base']],
 ['prototype lookup',`let calls=0;const p=Object.create(Intl.Collator.prototype);const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){calls++;return p}return t[k]}});const f=Reflect.construct(Intl.Collator,['en',{sensitivity:'base'}],C);return [f.resolvedOptions().sensitivity,calls,Object.getPrototypeOf(f)===p];`,['base',1,true]],
 ['prototype capture order',`let log='';const C=function(){};const p=C.prototype;const f=Reflect.construct(Intl.Collator,[[{toString(){log+='l';C.prototype={};return 'en'}}]],C);return [Object.getPrototypeOf(f)===p,log];`,[true,'l']],
 ['primitive prototype fallback',`function C(){}C.prototype=7;const f=Reflect.construct(Intl.Collator,['en'],C);return Object.getPrototypeOf(f)===Intl.Collator.prototype;`,true],
 ['abrupt option',`const reason={};let calls=0;try{new Intl.Collator('en',{get collation(){calls++;throw reason},get sensitivity(){calls+=10}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['invalid options',`try{new Intl.Collator('en',null)}catch(e){return e.name}`,'TypeError'],
 ['invalid option before later getter',`let calls=0;try{new Intl.Collator('en',{usage:'invalid',get sensitivity(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['bound constructor',`const F=Intl.Collator.bind(null,'en',{sensitivity:'base'});return new F().resolvedOptions().sensitivity;`,'base'],
 ['promise callback',`const f=await Promise.resolve('en').then(Intl.Collator);return f.resolvedOptions().locale;`,'en'],
 ['boolean options',`const f=new Intl.Collator('en',{numeric:{valueOf(){throw 'unused'}},ignorePunctuation:true});const o=f.resolvedOptions();return [o.numeric,o.ignorePunctuation];`,[true,true]]
] as const)('retains Collator %s across checkpoints',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject({ok:true,returnValue});
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue});
});

it('restores Collator installation independently without repeating locale reads',async()=>{
 const source=`let calls=0;await 0;const list={get length(){calls++;return 1},0:'en'};const f=new Intl.Collator(list,{sensitivity:'base'});return [f.resolvedOptions().sensitivity,calls];`;
 const initial=run(source);let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:['base',1]});
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Intl.Collator.create'&&heap[node.state.id].entries.phase==='install');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['base',1]});
  for(const key of ['result','prototype','lookup']){
   const invalid=JSON.parse(JSON.stringify(snapshot));delete invalid.heap[frame.state.id].entries[key];
   await expect(run(source,{snapshot:invalid})).rejects.toThrow();
  }
  return;
 }
 throw new Error('No Collator installation checkpoint');
});
