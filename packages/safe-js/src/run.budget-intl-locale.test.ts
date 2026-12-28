import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';
it.each([
 ['tag',`let calls=0;const value=new Intl.Locale({toString(){calls++;return 'en-US'}});return [value.toString(),calls];`,['en-US',1]],
 ['options',`let calls=0;const value=new Intl.Locale('en',{get region(){calls++;return {toString(){calls++;return 'GB'}}},get numeric(){calls++;return true}});return [value.toString(),calls];`,['en-GB-u-kn',3]]
] as const)('retains Locale %s construction across checkpoints',async(_name,source,returnValue)=>{
 const expected={ok:true,returnValue};expect(await run(source)).toMatchObject(expected);
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['weekday conversion',`await 0;const value=new Intl.Locale('en',{firstDayOfWeek:{toString(){calls++;return '1'}}});return [value.toString(),calls];`,['en-u-fw-mon',1]],
 ['base validation order',`await 0;try{new Intl.Locale('en',{language:{toString(){calls++;return 'x'}},get region(){calls+=10;return 'GB'}})}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['extension validation order',`await 0;try{new Intl.Locale('en',{calendar:{toString(){calls++;return '!'}},get collation(){calls+=10}})}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['abrupt identity',`await 0;const reason={};try{new Intl.Locale('en',{get region(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['stored locale input',`const tag=new Intl.Locale('en-u-ca-yes');tag.toString=()=>{calls++;throw 1};await 0;return [new Intl.Locale(tag).toString(),calls];`,['en-u-ca-yes',0]],
 ['variants and extensions',`await 0;const value=new Intl.Locale('en-u-ca-yes',{variants:{toString(){calls++;return 'fonipa'}},calendar:{toString(){calls++;return 'gregory'}},numeric:true});return [value.toString(),calls];`,['en-fonipa-u-ca-gregory-kn',2]]
] as const)('preserves Locale %s across one-step restores',async(_name,body,returnValue)=>{
 const source=`let calls=0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('retains the constructor prototype lookup and independently restores completed option reads',async()=>{
 const source=`let log='';function Target(){};const target=new Proxy(Target,{get(t,k){if(k==='prototype')log+='p';return t[k]}});const options={get language(){log+='l';return 'de'},get region(){log+='r';return 'DE'}};await 0;const result=Reflect.construct(Intl.Locale,['en',options],target);return [Intl.Locale.prototype.toString.call(result),log,Object.getPrototypeOf(result)===Target.prototype];`;
 const initial=run(source),expected={ok:true,returnValue:['de-DE','plr',true]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<150;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.Locale.create'&&heap[f.state.id].entries.tag!==undefined&&heap[heap[f.state.id].entries.tag.id].entries.index===2);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  heap[heap[frame.state.id].entries.tag.id].entries.index=99;
  await expect(run(source,{snapshot})).rejects.toThrow('Invalid Locale option position');return;
 }
 throw new Error('No completed Locale option checkpoint');
});

it.each(['toString','getWeekInfo','maximize','minimize','baseName'])('retains indirect Locale %s calls across slices',async(method)=>{
 const source=`const value=new Intl.Locale('en');await 0;const method=${method==='baseName'?"Object.getOwnPropertyDescriptor(Intl.Locale.prototype,'baseName').get":`Intl.Locale.prototype.${method}`};const result=method.call(value);return ${method==='maximize'||method==='minimize'?'result.toString()':'result'};`;
 const initial=run(source);let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 const expected=await initial;
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:expected.ok,returnValue:expected.ok?expected.returnValue:undefined});
});
