import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['name-get','name-string','message-get','message-string'])('retains Error.toString %s across repeated restore',async phase=>{
  const name=phase==='name-get'?'get name(){delete this.name;mark();return "Custom"}':phase==='name-string'?'name:{toString(){mark();return "Custom"}}':'name:"Custom"';
  const message=phase==='message-get'?'get message(){delete this.message;mark();return "message"}':phase==='message-string'?'message:{toString(){mark();return "message"}}':'message:"message"';
  const source=`return Error.prototype.toString.call({${name},${message}});`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:'Custom: message'});
    expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:'Custom: message'});}
});

it('retains every Error.toString phase through successive checkpoints',async()=>{
  const source='const log=[];const e={get name(){delete this.name;mark(1);log.push(1);return {get toString(){mark(2);return ()=>"Custom"}}},get message(){delete this.message;mark(3);log.push(3);return {toString(){mark(4);return "message"}}}};return [Error.prototype.toString.call(e),log];';
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=4;step++){
    const entered=Promise.withResolvers<void>();const mark=vi.fn((current:number)=>{if(current<step)throw new Error('Repeated completed phase');if(current===step)entered.resolve();});
    const original=run(source,{snapshot,bindings:{mark}});
    try{await entered.promise;await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:['Custom: message',[1,3]]});}
    expect(mark.mock.calls.flat()).toEqual(Array.from({length:5-step},(_,i)=>i+step));
  }
  const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:['Custom: message',[1,3]]});expect(mark).not.toHaveBeenCalled();
});

it.each(['name','message'])('preserves abrupt %s conversion and finally across Error.toString restore',async key=>{
  const source=`const sentinel={};const e={name:"Custom",message:"message"};e.${key}={toString(){mark();throw sentinel}};let result;try{Error.prototype.toString.call(e);}catch(e){result=e===sentinel;}finally{result=[result,"finally"]}return result;`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,'finally']});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,'finally']});}
});

it.each(['name','message'])('retains Error.toString proxy %s lookup and invariant check',async key=>{
  const source=`const target={name:"Custom",message:"message"};const e=new Proxy(target,{get(target,key){if(key==="${key}"){mark();Object.defineProperty(target,key,{value:target[key],writable:false,configurable:false})}return target[key]}});return Error.prototype.toString.call(e);`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:'Custom: message'});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:'Custom: message'});}
});

it('retains Error.toString coercion progress across bounded budgets',async()=>{
  const source='return Error.prototype.toString.call({get name(){effect("name");return {toString(){effect("name-string");return "Custom"}}},get message(){effect("message");return {toString(){effect("message-string");return "message"}}}});';
  const effect=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:4})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'Custom: message'});
  expect(effect.mock.calls.flat()).toEqual(['name','name-string','message','message-string']);
});
