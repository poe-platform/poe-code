import {expect,it} from 'vitest';
import {parseModule} from '../parse/parser.js';
import {createExecutionRoot} from '../parse/execution-root.js';
import {interpret} from './interpreter.js';
import {Budget} from './budget.js';
import {createOrdinaryObject} from './object-model.js';
import {createSandboxClosure} from './values.js';
import {restoreSandboxRegExpIterator} from './regexp-iterator.js';

it.each([
  ['spread','return [...target];',[7]],
  ['for-of','let value;for(const x of target)value=x;return value;',7],
  ['destructuring','const [x]=target;return x;',7],
  ['for-await','let value;for await(const x of target)value=x;return value;',7]
] as const)('uses inherited SDK iterator methods during %s',async(_name,source,returnValue)=>{
  const iterator=restoreSandboxRegExpIterator({matcher:undefined,input:undefined,exhausted:true});
  const target=createOrdinaryObject(iterator);
  let calls=0;
  target.next=createSandboxClosure({sandbox:true,call:()=>({done:calls++>0,value:7})});
  expect(await interpret(createExecutionRoot(parseModule(source)),{budget:new Budget(),bindings:{target}}))
    .toMatchObject({ok:true,returnValue});
});

it.each([undefined,null,7])('respects an own iterator method shadowing the SDK fallback: %s',async(method)=>{
  const iterator=restoreSandboxRegExpIterator({matcher:undefined,input:undefined,exhausted:true});
  const target=createOrdinaryObject(iterator);
  Object.defineProperty(target,Symbol.iterator,{value:method});
  target.next=createSandboxClosure({sandbox:true,call:()=>({done:true,value:undefined})});
  await expect(interpret(createExecutionRoot(parseModule('return [...target];')),{budget:new Budget(),bindings:{target}}))
    .rejects.toMatchObject({name:'TypeError'});
});

it('captures next once with the original receiver through nested SDK prototypes',async()=>{
  const iterator=restoreSandboxRegExpIterator({matcher:undefined,input:undefined,exhausted:true});
  const target=createOrdinaryObject(createOrdinaryObject(iterator));
  let reads=0,calls=0;
  const next=createSandboxClosure({sandbox:true,call:(_args,context)=>{
    expect(context?.thisValue).toBe(target);
    return {done:calls++>0,value:7};
  }});
  Object.defineProperty(target,'next',{get(){reads++;return next;}});
  expect(await interpret(createExecutionRoot(parseModule('return [...target];')),{budget:new Budget(),bindings:{target}}))
    .toMatchObject({ok:true,returnValue:[7]});
  expect([reads,calls]).toEqual([1,2]);
});
