import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"missing value",source:"let calls=0;const it={[Symbol.iterator](){return this},next(){calls++;return {done:false}},return(){return {}}};const [x=7]=it;return [x,calls]",expected:[7,1]},
  {name:"missing done",source:"let calls=0;const it={[Symbol.iterator](){return this},next(){calls++;return {value:7}},return(){return {}}};const [x]=it;return [x,calls]",expected:[7,1]},
  {name:"inherited value",steps:2,source:"const log=[];const result=Object.create(Object.create({get value(){log.push('value');return 7}}));result.done=false;const it={[Symbol.iterator](){return this},next(){log.push('next');return result},return(){log.push('close');return {}}};const [x]=it;return [x,log]",expected:[7,['next','value','close']]},
  {name:"proxy handler getter",steps:2,source:"const log=[];const result=new Proxy({done:false,value:7},{get get(){log.push('handler');return (target,key)=>{log.push(key);return target[key]}}});const it={[Symbol.iterator](){return this},next(){log.push('next');return result},return(){log.push('close');return {}}};const [x]=it;return [x,log]",expected:[7,['next','handler','done','handler','value','close']]},
  {name:"called function",steps:2,source:"let calls=0;const it={[Symbol.iterator](){return this},next(){calls++;return {done:false}},return(){return {}}};function f([x=7]){return x}return [f(it),calls]",expected:[7,1]},
  {name:"original throw and cleanup",steps:2,source:"const log=[];const it={[Symbol.iterator](){return this},next(){return {done:false}},get return(){log.push('get');return ()=>{log.push('close');throw 'close'}}};function fail(){throw 'original'}try{const [x=fail()]=it}catch(e){return [e,log]}",expected:['original',['get','close']]},
  {name:"rest element",steps:2,source:"let calls=0;const it={[Symbol.iterator](){return this},next(){return {done:++calls>2}}};const [...xs]=it;return [xs,calls]",expected:[[undefined,undefined],3]},
])("retains destructuring result reads: $name",async({source,expected,steps=1})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<130;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("validates and independently restores a retained result lookup",async()=>{
  const source="let calls=0;const it={[Symbol.iterator](){return this},next(){calls++;return {done:false}},return(){return {}}};const [x=7]=it;return [x,calls]";
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const generator=Object.values(heap).find(node=>Object.values(node.expressionStates??{}).some((state:any)=>state.readProperty!==undefined));
    if(generator===undefined)continue;
    const key=Object.keys(generator.expressionStates).find(key=>generator.expressionStates[key].readProperty!==undefined)!;
    const state=generator.expressionStates[key];
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[7,1]});
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[7,1]});
    for(const phase of ['set','accessor']){
      const changed=structuredClone(snapshot!);
      (changed.heap as Record<string,any>)[state.readProperty.id].entries.phase=phase;
      expect(()=>restore(changed,{source})).toThrow();
    }
    return;
  }
  throw new Error('No result lookup checkpoint');
});
