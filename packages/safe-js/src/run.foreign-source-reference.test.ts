import {assert,expect,it} from "vitest";
import {Budget} from "./interp/budget.js";
import {Scope} from "./interp/scope.js";
import {interpret} from "./interp/interpreter.js";
import {createBuiltinBindings} from "./interp/globals.js";
import {createModuleNamespace} from "./interp/module-namespace.js";
import {attachSourceLoader,createModuleEnvironment} from "./modules/registry.js";
import {parseExecutableModule} from "./parse/parser.js";
import {createExecutionRoot} from "./parse/execution-root.js";
import {getClosureOrigin} from "./interp/closure-origin.js";
import {isSandboxClosure} from "./interp/values.js";
import {serialize} from "./snapshot/serialize.js";
import {restore} from "./snapshot/restore.js";

it.each([
  {intrinsic:"eval",expression:"callee('import(\"./value\")')"},
  {intrinsic:"Function",expression:"callee('return import(\"./value\")')()"},
  {intrinsic:"(async function(){}).constructor",expression:"callee('return import(\"./value\")')()"},
  {intrinsic:"(function*(){}).constructor",expression:"callee('return import(\"./value\")')().next().value"},
  {intrinsic:"(async function*(){}).constructor",expression:"(await callee('return import(\"./value\")')().next()).value"}
].flatMap(test=>["foreign","foreign.bind(null)","new Proxy(foreign,{})"].flatMap(callee=>[false,true].map(reaction=>({...test,callee,reaction,scopeIdentity:false}))))
  .concat(["eval","Function"].map(intrinsic=>({intrinsic,expression:intrinsic==="eval"?"callee('import(\"./value\")')":"callee('return import(\"./value\")')()",callee:"foreign",reaction:false,scopeIdentity:true}))))("uses the caller module for foreign $intrinsic imports with $callee (reaction=$reaction, scope=$scopeIdentity)",async({intrinsic,expression,callee,reaction,scopeIdentity})=>{
  const requests:string[][]=[];
  const budget=new Budget();
  const scope=new Scope(createBuiltinBindings({budget}));
  scope.moduleEnvironment=createModuleEnvironment({host:{}},{budget});
  attachSourceLoader(scope.moduleEnvironment,async(specifier,referrer)=>{
    requests.push([specifier,referrer]);
    return createModuleNamespace({value:referrer});
  });
  const owner=await interpret(createExecutionRoot(parseExecutableModule(`return ${intrinsic}`)),{
    scope,useScopeDirectly:true,budget,sourceReference:{referrer:"owner"}
  });
  assert(owner.ok);
  const callerBudget=new Budget();
  const callerScope=new Scope({...createBuiltinBindings({budget:callerBudget}),foreign:owner.returnValue});
  callerScope.moduleId="factory";
  callerScope.moduleEnvironment=createModuleEnvironment({host:{}},{budget:callerBudget});
  expect(await interpret(createExecutionRoot(parseExecutableModule(`const callee=${callee};return (await ${reaction?`Promise.resolve().then(async()=>${expression})`:expression}).value;`)),{
    budget:callerBudget,scope:callerScope,useScopeDirectly:true,sourceReference:scopeIdentity?undefined:{referrer:"factory"}
  })).toMatchObject({ok:true,returnValue:"factory"});
  expect(requests).toEqual([["./value","factory"]]);
});

it.each([
  {intrinsic:"eval",create:"foreign('()=>import(\"./value\")')",call:"saved()"},
  {intrinsic:"Function",create:"foreign('return import(\"./value\")')",call:"saved()"},
  {intrinsic:"(async function(){}).constructor",create:"foreign('return import(\"./value\")')",call:"saved()"},
  {intrinsic:"(function*(){}).constructor",create:"foreign('return import(\"./value\")')",call:"saved().next().value"},
  {intrinsic:"(async function*(){}).constructor",create:"foreign('return import(\"./value\")')",call:"(await saved().next()).value"}
])("retains a foreign $intrinsic function's caller source across repeated restores",async({intrinsic,create,call})=>{
  const budget=new Budget(),scope=new Scope(createBuiltinBindings({budget}));
  scope.moduleEnvironment=createModuleEnvironment({host:{}},{budget});
  const owner=await interpret(createExecutionRoot(parseExecutableModule(`return ${intrinsic}`)),{
    scope,useScopeDirectly:true,budget,sourceReference:{referrer:"owner"}
  });
  assert(owner.ok);
  const callerBudget=new Budget(),source=`return ${create};`;
  const result=await interpret(createExecutionRoot(parseExecutableModule(source)),{
    budget:callerBudget,bindings:{...createBuiltinBindings({budget:callerBudget}),foreign:owner.returnValue},sourceReference:{referrer:"factory"}
  });
  assert(result.ok);
  let saved=result.returnValue;
  for(let cycle=0;cycle<2;cycle++){
    const wire=serialize({source,currentAstNodeId:1,scopeChain:[{id:"root",bindings:{saved}}],callStack:[],pendingPromises:[],moduleBindings:{}});
    const restored=restore(JSON.parse(JSON.stringify(wire)),{source,modules:{host:{}}});
    saved=restored.currentScope.lookup("saved").value;
    assert(isSandboxClosure(saved));
    const environment=getClosureOrigin(saved)!.scope.lookupModuleEnvironment();
    assert(environment!==undefined);
    const requests:string[][]=[];
    attachSourceLoader(environment,async(specifier,referrer)=>{
      requests.push([specifier,referrer]);return createModuleNamespace({value:referrer});
    });
    const executionBudget=new Budget();
    expect(await interpret(createExecutionRoot(parseExecutableModule(`return (await ${call}).value;`)),{
      budget:executionBudget,bindings:{...createBuiltinBindings({budget:executionBudget}),saved},sourceReference:{referrer:"later"}
    })).toMatchObject({ok:true,returnValue:"factory"});
    expect(requests).toEqual([["./value","factory"]]);
  }
});
