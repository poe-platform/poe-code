import {expect,it,vi} from 'vitest';
import {Budget,createRealm,dump,declareHostOperation,defineExtension,type RunSnapshot} from './index.js';

it('restores a realm after budget exhaustion without repeating completed evaluations',async()=>{
  const effect=vi.fn();const realm=createRealm({bindings:{effect},budget:new Budget({maxSteps:80})});
  try{
    expect(await realm.evaluate('globalThis.total=0;effect("init");')).toMatchObject({ok:true});
    await expect(realm.evaluate('for(let i=0;i<20;i++){effect(i);total+=i;}')).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    await expect(dump(realm)).rejects.toMatchObject({code:'budgetExceeded'});
    const snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
    const before=effect.mock.calls.flat();expect(before.length).toBeGreaterThan(1);
    const restored=createRealm({snapshot,bindings:{effect}});
    try{expect(await restored.evaluate('return total;')).toMatchObject({ok:true,returnValue:190});}
    finally{await restored.close();}
    expect(effect.mock.calls.flat()).toEqual(['init',...Array.from({length:20},(_,i)=>i)]);
  }finally{await realm.close();}
});

it('keeps a previously paused realm recoverable after a resumed budget failure',async()=>{
  const entered=Promise.withResolvers<void>();const source='globalThis.total=0;mark();for(let i=0;i<10;i++){effect(i);total+=i;}';
  const original=createRealm({bindings:{mark:()=>entered.resolve(),effect:()=>{}}});const execution=original.evaluate(source).catch(()=>undefined);
  let snapshot:RunSnapshot;
  try{await entered.promise;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  const effect=vi.fn(),mark=vi.fn();let result;
  for(let slice=0;slice<10;slice++){
    const restored=createRealm({snapshot,bindings:{mark,effect},budget:new Budget({maxSteps:60})});
    try{
      try{result=await restored.evaluate('return total;');break;}
      catch(error){expect(error).toMatchObject({budget:'steps'});}
      snapshot=JSON.parse(await dump(restored,{onFailure:'checkpoint'}));
    }finally{await restored.close();}
  }
  expect(result).toMatchObject({ok:true,returnValue:45});expect(mark).not.toHaveBeenCalled();expect(effect.mock.calls.flat()).toEqual(Array.from({length:10},(_,i)=>i));
});

it('preserves classic script globals after a failure checkpoint',async()=>{
  const original=createRealm({classicScripts:true,budget:new Budget({maxSteps:60})});
  try{
    await expect(original.evaluate('let total=0;for(let i=0;i<20;i++)total+=i;')).rejects.toMatchObject({budget:'steps'});
    const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));const restored=createRealm({snapshot});
    try{expect(await restored.evaluate('total;')).toMatchObject({ok:true,returnValue:190});}
    finally{await restored.close();}
  }finally{await original.close();}
});

it('recovers the pending execution after cancelling a persistent realm',async()=>{
  const controller=new AbortController();const entered=Promise.withResolvers<void>();const effect=vi.fn();
  const original=createRealm({signal:controller.signal,bindings:{effect,wait:declareHostOperation(()=>{entered.resolve();return new Promise(()=>{});},'re-issue')}});
  const execution=original.evaluate('effect();globalThis.answer=await wait();').catch(error=>error);
  try{
    await entered.promise;controller.abort(new Error('stop'));expect(await execution).toMatchObject({message:'stop'});
    const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));const wait=vi.fn(()=>Promise.resolve(7));
    const restored=createRealm({snapshot,bindings:{effect,wait:declareHostOperation(wait,'re-issue')}});
    try{expect(await restored.evaluate('return answer;')).toMatchObject({ok:true,returnValue:7});}
    finally{await restored.close();}
    expect(effect).toHaveBeenCalledTimes(1);expect(wait).toHaveBeenCalledTimes(1);
  }finally{await original.close();await execution;}
});

it('continues to reject snapshots of normally closed realms',async()=>{
  const realm=createRealm();await realm.evaluate('return 1;');await realm.close();
  await expect(dump(realm,{onFailure:'checkpoint'})).rejects.toThrow('closed');
});

it('restores a realm source-module evaluation after its execution budget fails',async()=>{
  const effect=vi.fn();const original=createRealm({bindings:{effect},budget:new Budget({maxSteps:320})});
  try{
    await expect(original.evaluate('globalThis.total=0;for(let i=0;i<100;i++){effect(i);total+=i;}export const result=total;',
      {sourceType:'module',filename:'entry'})).rejects.toMatchObject({budget:'steps'});
    expect(effect.mock.calls.length).toBeGreaterThan(0);
    const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));expect(snapshot.moduleGraph).toBeDefined();
    const restored=createRealm({snapshot,bindings:{effect}});
    try{expect(await restored.evaluate('return total;')).toMatchObject({ok:true,returnValue:4950});}
    finally{await restored.close();}
    expect(effect.mock.calls.flat()).toEqual(Array.from({length:100},(_,i)=>i));
  }finally{await original.close();}
});

it('resumes a synchronous abort inside a realm loop without truncating it',async()=>{
  const controller=new AbortController();const effect=vi.fn();
  const original=createRealm({signal:controller.signal,bindings:{effect,stop:()=>controller.abort(new Error('stop'))}});
  try{
    await expect(original.evaluate('globalThis.total=0;for(let i=0;i<10;i++){effect(i);total+=i;if(i===3)stop();}')).rejects.toThrow('stop');
    const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
    const stop=vi.fn();const restored=createRealm({snapshot,bindings:{effect,stop}});
    try{expect(await restored.evaluate('return total;')).toMatchObject({ok:true,returnValue:45});}
    finally{await restored.close();}
    expect(stop).not.toHaveBeenCalled();expect(effect.mock.calls.flat()).toEqual(Array.from({length:10},(_,i)=>i));
  }finally{await original.close();}
});

it('retains a terminal realm error',async()=>{
  const original=createRealm({budget:new Budget({stringLength:100})});
  try{
    await expect(original.evaluate('globalThis.before=1;throw new Error("failed");globalThis.after=2;')).rejects.toBeDefined();
    const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
    const restored=createRealm({snapshot});
    try{await expect(restored.evaluate('return [before,after];')).rejects.toBeDefined();}
    finally{await restored.close();}
  }finally{await original.close();}
});

it('resumes string admission after increasing a realm budget',async()=>{
  const mark=vi.fn();const original=createRealm({bindings:{mark},budget:new Budget({stringLength:100})});
  try{
    await expect(original.evaluate('globalThis.before=1;globalThis.text="a".repeat({valueOf(){mark();return 200}});globalThis.after=2;'))
      .rejects.toMatchObject({budget:'stringLength'});
    const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
    for(let cycle=0;cycle<2;cycle++){
      const restored=createRealm({snapshot,bindings:{mark}});
      try{expect(await restored.evaluate('return [before,text.length,after];')).toMatchObject({ok:true,returnValue:[1,200,2]});}
      finally{await restored.close();}
    }
    expect(mark).toHaveBeenCalledOnce();
  }finally{await original.close();}
});

it('waits for an abort checkpoint requested before evaluation settles',async()=>{
  const controller=new AbortController();const entered=Promise.withResolvers<void>();
  const original=createRealm({signal:controller.signal,bindings:{wait:declareHostOperation(()=>{entered.resolve();return new Promise(()=>{});},'re-issue')}});
  const execution=original.evaluate('globalThis.answer=await wait();').catch(error=>error);
  try{
    await entered.promise;controller.abort(new Error('stop'));
    const captured=dump(original,{onFailure:'checkpoint'});void captured.catch(()=>undefined);await execution;
    expect(JSON.parse(await captured).execution).toBeDefined();
  }finally{await original.close();await execution;}
});

it('retains restored realm progress across successive fresh budgets',async()=>{
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<12;slice++){
    const realm=createRealm({snapshot,bindings:{effect},budget:new Budget({maxSteps:60})});
    try{
      try{
        result=await realm.evaluate(snapshot===undefined?'globalThis.total=0;for(let i=0;i<10;i++){effect(i);total+=i;}return total;':'return total;');
        break;
      }catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
      snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
    }finally{await realm.close();}
  }
  expect(result).toMatchObject({ok:true,returnValue:45});expect(effect.mock.calls.flat()).toEqual(Array.from({length:10},(_,i)=>i));
});

it('resumes a realm loop after timer cancellation',async()=>{
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const realm=createRealm({signal:controller.signal,bindings:{arm:()=>{timer=setTimeout(()=>controller.abort(new Error('timer-stop')),0);}}});
  try{
    await expect(realm.evaluate('globalThis.total=0;arm();for(let i=0;i<1000;i++)total+=i;')).rejects.toThrow('timer-stop');
    const snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
    const arm=vi.fn();const restored=createRealm({snapshot,bindings:{arm}});
    try{expect(await restored.evaluate('return total;')).toMatchObject({ok:true,returnValue:499500});}
    finally{await restored.close();}
    expect(arm).not.toHaveBeenCalled();
  }finally{clearTimeout(timer);await realm.close();}
});

it('preserves the terminal error of an unrepresented nested evaluation',async()=>{
  const extension=defineExtension({manifest:{version:1,name:'nested-failure',capabilities:['source:nested'],globals:['nested']},
    setup(context){return {globals:{nested:context.nestedOperation(()=>context.evaluateNested('globalThis.total=0;for(let i=0;i<100;i++)total+=i;'))}};}});
  const realm=createRealm({extensions:[extension],grants:['source:nested'],budget:new Budget({maxSteps:80})});
  try{
    await expect(realm.evaluate('await nested();globalThis.after=true;')).rejects.toMatchObject({budget:'steps'});
    const snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
    const restored=createRealm({snapshot,extensions:[extension],grants:['source:nested']});
    try{await expect(restored.evaluate('return [total,after];')).rejects.toMatchObject({budget:'steps'});}
    finally{await restored.close();}
  }finally{await realm.close();}
});

it.each(['callback','reference'])('reports failure-checkpoint eligibility for a retained %s',async kind=>{
  const extension=defineExtension({manifest:{version:1,name:'retained-failure',capabilities:['guest:retain'],globals:['save']},
    setup(context){const save=()=>{};return {globals:{save:kind==='callback'?context.retainCallbackArguments(save):context.retainGuestArguments(save,0)}};}});
  const realm=createRealm({extensions:[extension],grants:['guest:retain'],budget:new Budget({maxSteps:80})});
  try{
    await expect(realm.evaluate(`save(${kind==='callback'?'()=>1':'({x:1})'});for(let i=0;i<100;i++);`)).rejects.toMatchObject({budget:'steps'});
    await expect(dump(realm,{onFailure:'checkpoint'})).rejects.toThrow('Realm snapshots require recovery');
  }finally{await realm.close();}
});

it('stops built-in effects at the abort checkpoint',async()=>{
  const controller=new AbortController();const log=vi.fn();const stop=vi.fn(()=>{controller.abort(new Error('stop'));return 7;});
  const realm=createRealm({signal:controller.signal,bindings:{stop},sink:{log,error:vi.fn()}});
  try{
    await expect(realm.evaluate('const value=stop();console.log(value);globalThis.after=1;')).rejects.toThrow('stop');
    expect(log).not.toHaveBeenCalled();const snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));
    const restored=createRealm({snapshot,bindings:{stop},sink:{log,error:vi.fn()}});
    try{expect(await restored.evaluate('return after;')).toMatchObject({ok:true,returnValue:1});}
    finally{await restored.close();}
    expect(stop).toHaveBeenCalledOnce();expect(log.mock.calls).toEqual([[7]]);
  }finally{await realm.close();}
});

it.each(['sync','timer'])('keeps execution when a restored realm is cancelled (%s)',async mode=>{
  const source='globalThis.total=0;for(let i=0;i<100;i++){effect(i);total+=i;if(i===10)stop();}';
  const effect=vi.fn();const original=createRealm({budget:new Budget({maxSteps:60}),bindings:{effect,stop:()=>{}}});let snapshot:RunSnapshot;
  try{await expect(original.evaluate(source)).rejects.toMatchObject({budget:'steps'});snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));}
  finally{await original.close();}
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const second=createRealm({snapshot,signal:controller.signal,bindings:{effect,stop:()=>{if(mode==='sync')controller.abort(new Error('stop'));}}});
  try{
    if(mode==='timer')timer=setTimeout(()=>controller.abort(new Error('stop')),0);
    await expect(second.evaluate('return total;')).rejects.toThrow('stop');
    snapshot=JSON.parse(await dump(second,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  }finally{clearTimeout(timer);await second.close();}
  const third=createRealm({snapshot,bindings:{effect,stop:()=>{}}});
  try{expect(await third.evaluate('return total;')).toMatchObject({ok:true,returnValue:4950});}
  finally{await third.close();}
  expect(effect.mock.calls.flat()).toEqual(Array.from({length:100},(_,i)=>i));
});

it.each(['sync','timer'])('resumes a cancelled source-module evaluation (%s)',async mode=>{
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;const effect=vi.fn();
  const realm=createRealm({signal:controller.signal,bindings:{effect,stop:()=>{if(mode==='sync')controller.abort(new Error('stop'));else timer=setTimeout(()=>controller.abort(new Error('stop')),0);}}});
  try{
    await expect(realm.evaluate('globalThis.total=0;for(let i=0;i<1000;i++){effect(i);total+=i;if(i===3)stop();}export const result=total;',
      {sourceType:'module',filename:'entry'})).rejects.toThrow('stop');
    const snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));const stop=vi.fn();
    const restored=createRealm({snapshot,bindings:{effect,stop}});
    try{expect(await restored.evaluate('return total;')).toMatchObject({ok:true,returnValue:499500});}
    finally{await restored.close();}
    expect(stop).not.toHaveBeenCalled();expect(effect.mock.calls.flat()).toEqual(Array.from({length:1000},(_,i)=>i));
  }finally{clearTimeout(timer);await realm.close();}
});

it.each(['early-abort','syntax','classic-budget'])('preserves an uninitialized realm failure (%s)',async mode=>{
  const controller=new AbortController();const reason=new Error('early-abort');
  const realm=createRealm({signal:controller.signal,...(mode==='classic-budget'?{classicScripts:true,budget:new Budget({maxSteps:1})}:{})});
  try{
    let failure:unknown;
    if(mode==='early-abort'){controller.abort(reason);failure=reason;}
    else failure=await realm.evaluate(mode==='syntax'?'function (':'let a=0;for(let i=0;i<20;i++)a+=i;').catch(error=>error);
    expect(failure).toBeInstanceOf(Error);
    await expect(dump(realm,{onFailure:'checkpoint'})).rejects.toBe(failure);
  }finally{await realm.close();}
});

it.each(['sync','timer','restored'])('recovers cancellation inside a queued promise reaction (%s)',async mode=>{
  const source='globalThis.total=0;await Promise.resolve().then(()=>{for(let i=0;i<1000;i++){effect(i);total+=i;if(i===15)stop();}});';
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;
  if(mode==='restored'){
    const first=createRealm({budget:new Budget({maxSteps:120}),bindings:{effect,stop:()=>{}}});
    try{await expect(first.evaluate(source)).rejects.toMatchObject({budget:'steps'});snapshot=JSON.parse(await dump(first,{onFailure:'checkpoint'}));}
    finally{await first.close();}
  }
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const realm=createRealm({snapshot,signal:controller.signal,bindings:{effect,stop:()=>{if(mode==='timer')timer=setTimeout(()=>controller.abort(new Error('reaction-stop')),0);else controller.abort(new Error('reaction-stop'));}}});
  try{
    await expect(realm.evaluate(snapshot===undefined?source:'return total;')).rejects.toThrow('reaction-stop');
    snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));const stop=vi.fn();
    const restored=createRealm({snapshot,bindings:{effect,stop}});
    try{expect(await restored.evaluate('return total;')).toMatchObject({ok:true,returnValue:499500});}
    finally{await restored.close();}
    expect(stop).not.toHaveBeenCalled();expect(effect.mock.calls.flat()).toEqual(Array.from({length:1000},(_,i)=>i));
  }finally{clearTimeout(timer);await realm.close();}
});

it.each(['reaction','generator'].flatMap(kind=>[false,true].map(restored=>({kind,restored}))))('recovers cancellation after await in $kind (restored $restored)',async({kind,restored:resume})=>{
  const body='await 0;for(let i=0;i<30;i++){effect(i);total+=i;if(i===15)stop();}';
  const source=`globalThis.total=0;${kind==='reaction'?`await Promise.resolve().then(async()=>{${body}});`:`async function* g(){${body}yield total;}await g().next();`}`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;
  if(resume){
    const first=createRealm({budget:new Budget({maxSteps:120}),bindings:{effect,stop:()=>{}}});
    try{await expect(first.evaluate(source)).rejects.toMatchObject({budget:'steps'});snapshot=JSON.parse(await dump(first,{onFailure:'checkpoint'}));}
    finally{await first.close();}
  }
  const controller=new AbortController();const realm=createRealm({snapshot,signal:controller.signal,bindings:{effect,stop:()=>controller.abort(new Error('post-await-stop'))}});
  try{
    await expect(realm.evaluate(snapshot===undefined?source:'return total;')).rejects.toThrow('post-await-stop');
    snapshot=JSON.parse(await dump(realm,{onFailure:'checkpoint'}));const stop=vi.fn();
    const recovered=createRealm({snapshot,bindings:{effect,stop}});
    try{expect(await recovered.evaluate('return total;')).toMatchObject({ok:true,returnValue:435});}
    finally{await recovered.close();}
    expect(stop).not.toHaveBeenCalled();expect(effect.mock.calls.flat()).toEqual(Array.from({length:30},(_,i)=>i));
  }finally{await realm.close();}
});
