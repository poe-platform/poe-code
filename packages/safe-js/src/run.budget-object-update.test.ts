import {expect,it} from "vitest";
import {createExecutionRoot} from "./parse/execution-root.js";
import {parseModule} from "./parse/parser.js";
import {validateGuestFunctionAst} from "./snapshot/guest-ast-validation.js";
import {Budget,declareHostOperation,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  {source:"globalThis.x=1;const before=x++;return [before,x];",expected:[1,2]},
  {source:"globalThis.x={valueOf(){delete globalThis.x;return 7}};try{x++}catch(e){return [e.name,Object.hasOwn(globalThis,'x')]}",expected:["ReferenceError",false]},
])("retains an object-environment update across step slices: $source",async({source,expected})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(["x++","x+=1"])("rejects an object-binding conversion attached to an unrelated has frame: %s",async(operation)=>{
  const source=`globalThis.x={valueOf(){return 'a' in new Proxy({a:1},{has(){mark();return true}})}};return ${operation};`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:operation==="x++"?1:2});}
  expect(()=>restore(snapshot,{source})).not.toThrow();
  const heap=snapshot.heap as Record<string,any>;
  const expression=Object.values(heap).flatMap(node=>Object.values(node.expressionStates??{})).find((state:any)=>state.kind===(operation==='x++'?'update':'identifier-assignment')) as any;
  expect(expression.referenceKind).toBe('object');
  expect(expression.frame).toBeUndefined();
  const frame=Object.entries(heap).find(([,node])=>node.kind==='reflection-frame'&&node.operation==='Reflect.has');
  expect(frame).toBeDefined();
  expression.call.frame={kind:'ref',id:Number(frame![0])};
  // Isolate source ownership from the heap's separate shared-frame check.
  delete frame![1].call;
  const root=Object.values(heap).find(node=>node.kind==='guest-generator'&&node.executionRoot!==undefined);
  expect(()=>validateGuestFunctionAst(root,createExecutionRoot(parseModule(source)),heap,()=>undefined))
    .toThrow('Invalid native conversion frame owner.');
});
