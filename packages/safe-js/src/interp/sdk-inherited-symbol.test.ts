import {expect,it} from 'vitest';
import {parse} from '../parse.js';
import {interpret} from './interpreter.js';
import {Budget} from './budget.js';
import {createOrdinaryObject} from './object-model.js';
import {restoreSandboxRegExpIterator} from './regexp-iterator.js';

it('inherits the implicit RegExp iterator identity method in a partial SDK realm',async()=>{
  const iterator=restoreSandboxRegExpIterator({matcher:undefined,input:undefined,exhausted:true});
  const target=createOrdinaryObject(iterator);
  const result=await interpret(parse('return target[key]!==undefined && target[key]()===target;'),{
    budget:new Budget(),bindings:{target,key:Symbol.iterator}
  });
  expect(result).toMatchObject({ok:true,returnValue:true});
});

it.each([
  ['tag',Symbol.toStringTag,'return target[key];','RegExp String Iterator'],
  ['absent symbol',Symbol('absent'),'return target[key];',undefined],
  ['nested identity',Symbol.iterator,'return target[key]()===target;',true]
] as const)('reads the %s through inherited SDK iterator state',async(_name,key,source,returnValue)=>{
  const iterator=restoreSandboxRegExpIterator({matcher:undefined,input:undefined,exhausted:true});
  const target=createOrdinaryObject(createOrdinaryObject(iterator));
  expect(await interpret(parse(source),{budget:new Budget(),bindings:{target,key}}))
    .toMatchObject({ok:true,returnValue});
});

it('keeps own symbol descriptors ahead of inherited SDK fallbacks',async()=>{
  const iterator=restoreSandboxRegExpIterator({matcher:undefined,input:undefined,exhausted:true});
  const target=createOrdinaryObject(iterator);
  Object.defineProperty(target,Symbol.iterator,{value:undefined});
  expect(await interpret(parse('return target[key];'),{budget:new Budget(),bindings:{target,key:Symbol.iterator}}))
    .toMatchObject({ok:true,returnValue:undefined});
});
