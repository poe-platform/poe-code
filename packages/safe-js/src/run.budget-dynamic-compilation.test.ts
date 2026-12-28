import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["normal", 'return Function("return 7")()', 7],
  ["async", 'return await (async function(){}).constructor("return 7")()', 7],
  ["generator", 'return (function*(){}).constructor("yield 7")().next().value', 7],
  ["async generator", 'return (await (async function*(){}).constructor("yield 7")().next()).value', 7],
  ["coercions", 'let log="";const f=Function({toString(){log+="p";return "x"}},{toString(){log+="b";return "return x+1"}});return [f(6),log]', [7,"pb"]],
  ["new target", 'let reads=0;const p={};const target=new Proxy(function(){},{get(t,k){reads++;return p}});const f=Reflect.construct(Function,["return 7"],target);return [f(),Object.getPrototypeOf(f)===p,reads]', [7,true,1]],
  ["syntax error", 'let n=0;try{Function({toString(){n++;return "return ("}})}catch(e){return [e instanceof SyntaxError,n]}', [true,1]],
  ["conversion error", 'let n=0;try{Function({toString(){n++;throw new RangeError()}},"return 7")}catch(e){return [e instanceof RangeError,n]}', [true,1]],
] as const)("retains dynamic function %s across one-step budgets",async(_label,source,expected)=>{
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<300;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error, String(error)).toMatchObject({code:"budgetExceeded",budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
