import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
 ["string", 'return String("missing").includes("missing");', true],
 ["string argument", 'let calls=0;const value=String("missing").includes((calls++,"missing"));return [value,calls];', [true,1]],
 ["receiver effects", 'let n=0;function receiver(){n++;return "abc"}const value=receiver().includes((n++,"b"));return [value,n];', [true,2]],
 ["lookup effects", 'let n=0;Object.defineProperty(String.prototype,"m",{get(){n++;return function(x){return this+x}}});const value="a".m((n++,"b"));return [value,n];', ["ab",2]],
 ["optional receiver", 'let n=0;const value=null?.includes(n++);return [value,n];', [undefined,0]],
 ["abrupt argument", 'let n=0;const marker={};function fail(){n++;throw marker}try{"abc".includes(fail())}catch(e){return [e===marker,n]}', [true,1]],
 ["array callback", 'let calls=0;const result=[1,2].map(x=>{calls++;return x*2});return [result,calls];', [[2,4],2]],
 ["array mutation", 'let calls=0;const a=[1,2];const length=a.push((calls++,3));return [a,length,calls];', [[1,2,3],3,1]],
 ["number", 'return Number(42).toString(16);', "2a"]
] as const)("retains the %s method receiver through argument checkpoints",async(_label,source,expected)=>{
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<150;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
  snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:expected});
});
