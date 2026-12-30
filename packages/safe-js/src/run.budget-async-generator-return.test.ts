import {expect,it} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each([
  {name:"delegated promise",body:"yield* it",value:"Promise.resolve(55)",expected:[{done:true,value:55},[55]]},
  {name:"ordinary yield promise",body:"try{yield 1}finally{log.push('finally')}",value:"Promise.resolve(55)",expected:[{done:true,value:55},['finally']]},
  {name:"delegated thenable",body:"yield* it",value:"({get then(){log.push('then');return r=>r(55)}})",expected:[{done:true,value:55},['then',55]]},
  {name:"delegated rejection",body:"return yield* it",value:"Promise.reject(7)",expected:[{done:true,value:7},['throw',7]]},
  {name:"ordinary yield rejection",body:"try{yield 1}catch(e){log.push('caught');return e}",value:"Promise.reject(7)",expected:[{done:true,value:7},['caught']]},
  {name:"promise constructor getter",body:"yield* it",value:"p",setup:"const p=Promise.resolve(55);Object.defineProperty(p,'constructor',{get(){log.push('constructor');return Promise}});",expected:[{done:true,value:55},['constructor',55]]}
].flatMap(test=>[1,2].map(steps=>({...test,steps}))))("retains $name return across $steps-step slices",async({body,value,setup="",expected,steps})=>{
  const source=`const log=[];${setup}const it={[Symbol.asyncIterator](){return this},next(){return {value:1}},
    return(v){log.push(v);return {done:true,value:v}},throw(e){log.push("throw",e);return {done:true,value:e}}};
    async function* f(){${body}}const g=f();await g.next();
    const r=await g.return(${value});return [r,log]`;
  const original=run(source);
  let snapshot=JSON.parse(await dump(original)),result;
  expect(await original).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
