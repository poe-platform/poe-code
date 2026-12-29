import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {parseModule} from "./parse/parser.js";
import {validateInterpreterSnapshot} from "./snapshot/validation.js";

it.each([
  {name:"loop",depth:1,source:"let n=0;while(n<3)n++;return n;",expected:3},
  {name:"nested calls",depth:3,source:"function f(n){return n===0?0:f(n-1)+1;}return f(2);",expected:2}
])("restores $name using the guest call-depth limit",async({source,depth,expected})=>{
  expect(await run(source,{budget:new Budget({maxCallDepth:depth})})).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:5,maxCallDepth:depth})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("still rejects guest calls that exceed the call-depth limit after restoring",async()=>{
  const source="function f(n){return n===0?0:f(n-1)+1;}return f(2);";
  let snapshot:RunSnapshot|undefined;let exceeded=false;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:5,maxCallDepth:2})});
    try{await execution;break;}
    catch(error){
      if((error as {budget?:string}).budget==="callDepth"){
        expect(error).toMatchObject({code:"budgetExceeded",current:3,limit:2});
        exceeded=true;break;
      }
      expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});
    }
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  }
  expect(snapshot).toBeDefined();expect(exceeded).toBe(true);
});

it("counts legacy inline binding data once while checking its nesting",()=>{
  const node=parseModule("return 1;").body[0]!;
  const snapshot={sourceHash:"test",currentAstNodeId:node.nodeId,scopeChain:[{id:1,bindings:{value:{a:"hello"}}}],callStack:[],pendingPromises:[],moduleBindings:{}};
  expect(()=>validateInterpreterSnapshot(snapshot,new Map([[node.nodeId!,node]]),new Budget({dataSize:11,maxCallDepth:4}))).not.toThrow();
});
