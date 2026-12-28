import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
 ["direct", 'const x=7;return eval("x+1");', 8],
 ["indirect", 'return (0,eval)("1+2");', 3],
 ["argument effects", 'let n=0;const value=eval((n++,"n+=2;n"));return [value,n];', [3,3]],
 ["nested eval", `return eval('eval("7")');`, 7],
 ["closure", 'const f=eval("let x=7;()=>x");return f();', 7],
 ["private name", 'class C{#x=7;read(){return eval("this.#x")}}return new C().read();', 7],
 ["new target", 'function C(){this.value=eval("new.target===C")}return new C().value;', true],
 ["syntax error", 'try{eval("var =")}catch(e){return e instanceof SyntaxError}', true]
] as const)("retains %s eval compilation across one-step budgets",async(_label,source,expected)=>{
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
  snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:expected});
});
