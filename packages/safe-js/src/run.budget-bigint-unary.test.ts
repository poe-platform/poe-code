import {expect,it} from 'vitest';
import {Budget,dump,restore,run,type RunSnapshot} from './index.js';

it.each([
  {name:'negation',source:'return -15n',expected:-15n},
  {name:'complement',source:'return ~15n',expected:~15n},
  {name:'postfix increment',source:'let x=15n;return [x++,x]',expected:[15n,16n]},
  {name:'member prefix decrement',source:'const o={x:15n};return [--o.x,o.x]',expected:[14n,14n]},
  {name:'coerced negation',source:'let calls=0;return [-{valueOf(){calls++;return 15n}},calls]',expected:[-15n,1]},
  {name:'coerced complement',source:'let calls=0;return [~{[Symbol.toPrimitive](){calls++;return 15n}},calls]',expected:[~15n,1]},
  {name:'coerced postfix decrement',source:'let calls=0,x={valueOf(){calls++;return 15n}};return [x--,x,calls]',expected:[15n,14n,1]},
  {name:'member getter and setter',source:'let gets=0,sets=0,calls=0,x=15n;const o={get x(){gets++;return {valueOf(){calls++;return x}}},set x(v){sets++;x=v}};return [o.x++,x,gets,sets,calls]',expected:[15n,16n,1,1,1]},
  {name:'private update',source:'class C{#x=15n;go(){return [this.#x++,this.#x]}}return new C().go()',expected:[15n,16n]},
  {name:'super update',source:'class B{get x(){return 15n}set x(v){this.v=v}}class C extends B{go(){return [--super.x,this.v]}}return new C().go()',expected:[14n,14n]},
  {name:'async function',source:'let calls=0;async function f(){calls++;return ~15n}return [await f(),calls]',expected:[~15n,1]},
  {name:'const update error',source:'const x=15n;try{x++}catch(e){return [e instanceof TypeError,x]}',expected:[true,15n]},
  {name:'unary plus error',source:'let calls=0;try{+{valueOf(){calls++;return 15n}}}catch(e){return [e instanceof TypeError,calls]}',expected:[true,1]},
])('retains BigInt $name across one-step budgets',async({source,expected})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {source:'return ~15n',kind:'unary',expected:~15n},
  {source:'let x=15n;return ++x',kind:'update',expected:16n},
])('independently restores BigInt $kind computation',async({source,kind,expected})=>{
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const expression=Object.values(snapshot!.heap as Record<string,any>).flatMap(node=>Object.values(node.expressionStates??{}))
      .find((entry:any)=>entry.kind===kind&&entry.phase==='compute') as any;
    if(expression===undefined)continue;
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:expected});
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:expected});
    expression.index=-1;
    expect(()=>restore(snapshot!,{source})).toThrow();
    return;
  }
  throw new Error('No arithmetic checkpoint');
});
