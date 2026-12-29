import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['42','null','{}','undefined'])('retains AggregateError before invoking invalid iterator next %s',async next=>{
  const source=`const v = { [Symbol.iterator]() { return { next: ${next} }; } }; try { new AggregateError(v); } catch (e) { return e.name; }`;
  const task=run(source,{budget:new Budget({maxSteps:15})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  const snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:'TypeError'});
});

it.each(['message','cause','iterator'])('restores Error construction during %s without repeating effects',async phase=>{
  const source=phase==='iterator'
    ? 'let calls=0;const values={[Symbol.iterator](){return this},next(){mark();calls++;return calls<3?{value:calls,done:false}:{done:true}}};const e=new AggregateError(values,"message");return [e.message,e.errors,calls];'
    : `let calls=0;const e=new TypeError(${phase==='message'?'{toString(){mark();calls++;return "message"}}':'"message"'},${phase==='cause'?'{get cause(){mark();calls++;return 7}}':'{cause:7}'});return [e.message,e.cause,calls];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  const expected=phase==='iterator'?['message',[1,2],3]:['message',7,1];
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});
    expect(mark).toHaveBeenCalledTimes(phase==='iterator'?4:0);
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it('advances AggregateError construction across fresh execution budgets',async()=>{
  const source='const e=new AggregateError([1,2,3],"message",{cause:7});return [e.message,e.errors,e.cause];';
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:['message',[1,2,3],7]});
});

it.each(['Error','TypeError','RangeError','ReferenceError','SyntaxError','URIError','EvalError','AggregateError','SuppressedError'])('preserves %s brand and descriptors through a message checkpoint',async name=>{
  const args=name==='AggregateError'?'[7],':name==='SuppressedError'?'7,8,':'';
  const source=`const e=${name}(${args}{toString(){mark();return "message"}},{cause:9});const d=Object.getOwnPropertyDescriptor(e,"message");return [e instanceof ${name},e instanceof Error,e.message,d.writable,d.enumerable,d.configurable,${name==='AggregateError'?'e.errors':name==='SuppressedError'?'[e.error,e.suppressed,e.cause]':'e.cause'}];`;
  const expected=[true,true,'message',true,false,true,name==='AggregateError'?[7]:name==='SuppressedError'?[7,8,undefined]:9];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each([
  {name:'prototype',setup:'const C=new Proxy(function(){},{get(target,key){if(key==="prototype"){mark();return proto}return target[key]}});',expression:'Reflect.construct(Error,["message"],C)',check:'Object.getPrototypeOf(e)===proto'},
  {name:'message getter',setup:'const msg={get toString(){delete this.toString;mark();return ()=>"message"}};',expression:'new Error(msg)',check:'e.message==="message"'},
  {name:'cause has trap',setup:'const options=new Proxy({cause:7},{has(target,key){mark();return key in target}});',expression:'new Error("message",options)',check:'e.cause===7'},
  {name:'iterator factory getter',setup:'const values={get [Symbol.iterator](){delete this[Symbol.iterator];mark();return function(){return [7].values()}}};',expression:'new AggregateError(values)',check:'e.errors[0]===7'},
  {name:'next getter',setup:'const values={[Symbol.iterator](){return {get next(){delete this.next;mark();return ()=>({done:true})}}}};',expression:'new AggregateError(values)',check:'e.errors.length===0'},
  {name:'done getter',setup:'let i=0;const values={[Symbol.iterator](){return this},next(){return {get done(){mark();return i++===1},value:7}}};',expression:'new AggregateError(values)',check:'e.errors[0]===7'},
  {name:'value getter',setup:'let i=0;const values={[Symbol.iterator](){return this},next(){return i++?{done:true}:{done:false,get value(){delete this.value;mark();return 7}}}};',expression:'new AggregateError(values)',check:'e.errors[0]===7'},
])('retains Error construction at $name',async({name,setup,expression,check})=>{
  const source=`const proto={};${setup}const e=${expression};return ${check};`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:true});expect(mark).toHaveBeenCalledTimes(name==='done getter'?1:0);}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:true});}
});

it.each(['message','cause','next','done','value'])('preserves abrupt %s completion and finally during Error construction',async phase=>{
  const source=`const sentinel={};let closed=false;const values={[Symbol.iterator](){return this},next(){${phase==='next'?'mark();throw sentinel;':`return {${phase==='done'?'get done(){mark();throw sentinel;}':'done:false'},${phase==='value'?'get value(){mark();throw sentinel;}':'value:7'}}`}},return(){closed=true;return {done:true}}};let result;try{new AggregateError(values,${phase==='message'?'{toString(){mark();throw sentinel;}}':'"message"'},${phase==='cause'?'{get cause(){mark();throw sentinel;}}':'{}'});}catch(e){result=e===sentinel;}finally{result=[result,closed];}return result;`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,false]});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,false]});}
});
