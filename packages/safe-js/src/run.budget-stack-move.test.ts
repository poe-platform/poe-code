import {expect, it} from 'vitest';
import {Budget, dump, run, type RunSnapshot} from './index.js';

it.each(['DisposableStack','AsyncDisposableStack'] as const)('retains %s move across one-step checkpoints', async kind => {
 const source=`let log='';const s=new ${kind}();s.defer(()=>{log+='d'});await 0;const t=s.move();${kind==='DisposableStack'?'t.dispose()':'await t.disposeAsync()'};return [s.disposed,t.disposed,log]`,initial=run(source),expected={ok:true,returnValue:[true,true,'d']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['DisposableStack','AsyncDisposableStack'] as const)('moves %s resources during a registration getter once', async kind => {
 const symbol=kind==='DisposableStack'?'dispose':'asyncDispose';
 const source=`let log='',moved;const s=new ${kind}();s.defer(()=>{log+='a'});const r={get [Symbol.${symbol}](){log+='g';moved=s.move();return function(){log+=this===r?'b':'wrong'}}};await 0;s.use(r);${kind==='DisposableStack'?'moved.dispose()':'await moved.disposeAsync()'};return [s.disposed,moved.disposed,log]`,initial=run(source),expected={ok:true,returnValue:[true,true,'gba']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['DisposableStack','AsyncDisposableStack'] as const)('preserves %s move prototype and ownership across independent restores', async kind => {
 const source=`let calls=0;class Sub extends ${kind}{}const s=new Sub();s.own=42;s.defer(()=>{calls++});const t=s.move();await 0;let rejected=false;try{s.move()}catch(e){rejected=e instanceof ReferenceError}${kind==='DisposableStack'?'s.dispose();t.dispose();t.dispose()':'await s.disposeAsync();await t.disposeAsync();await t.disposeAsync()'};return [calls,rejected,Object.getPrototypeOf(t)===${kind}.prototype,t.own,t.disposed]`;
 const initial=run(source),snapshot:RunSnapshot=JSON.parse(await dump(initial)),expected={ok:true,returnValue:[1,true,true,undefined,true]};
 expect(await initial).toMatchObject(expected);
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});
