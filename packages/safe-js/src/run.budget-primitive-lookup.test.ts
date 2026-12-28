import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["bigint", 'return (1n).missing;', undefined],
  ["symbol", 'return Symbol("s").missing;', undefined],
  ["optional missing method", 'let n=0;const value="abc".missing?.(n++);return [value,n];', [undefined,0]],
  ["own string members", 'return ["abc".length,"abc"[1]];', [3,"b"]],
  ["inherited getter", 'let n=0;Object.defineProperty(Object.prototype,"probe",{get(){n++;return typeof this}});return [(42).probe,n];', ["number",1]],
  ["inherited string index", 'String.prototype[5]="later";return "abc"[5];', "later"],
  ["computed missing key", 'let n=0;const key={toString(){n++;return "missing"}};const value="abc"[key];return [value,n];', [undefined,1]],
  ["string", 'return "abc".missing;', undefined],
  ["number", 'return (42).missing;', undefined],
  ["boolean", 'return true.missing;', undefined]
] as const)("finishes %s lookup across one-step budgets",async(_label,source,expected)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
