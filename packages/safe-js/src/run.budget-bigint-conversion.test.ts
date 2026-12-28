import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  {name:'string',source:'return BigInt("12345")',expected:12345n,steps:1},
  {name:'number',source:'return BigInt(7)',expected:7n,steps:16},
  {name:'boolean',source:'return BigInt(true)',expected:1n,steps:16},
  {name:'object conversion',source:'let calls=0;const value={valueOf(){calls++;return "123"}};return [BigInt(value),calls]',expected:[123n,1],steps:1},
  {name:'inherited primitive hook',source:'const log=[];const value=Object.create(Object.create({get [Symbol.toPrimitive](){log.push("get");return hint=>{log.push(hint);return "255"}}}));return [BigInt(value),log]',expected:[255n,['get','number']],steps:1},
  {name:'invalid text',source:'let calls=0;try{BigInt({valueOf(){calls++;return "bad"}})}catch(e){return [e.name,calls]}',expected:['SyntaxError',1],steps:1},
  {name:'called async function',source:'let calls=0;async function f(){calls++;return BigInt("42")}return [await f(),calls]',expected:[42n,1],steps:1},
  {name:'existing bigint',source:'return BigInt(BigInt("42"))',expected:42n,steps:1},
  {name:'empty string',source:'return BigInt("")',expected:0n,steps:1},
  {name:'invalid number',source:'try{return BigInt(1.5)}catch(e){return e.name}',expected:'RangeError',steps:16},
])('retains BigInt $name conversion across $steps-step slices',async({source,expected,steps})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error,String(error)).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("restores BigInt cost progress independently and validates its position",async()=>{
  const source='let calls=0;const value={valueOf(){calls++;return "12345"}};return [BigInt(value),calls]';
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='BigInt.create');
    if(frame===undefined||heap[frame.state.id].entries.phase!=='cost')continue;
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[12345n,1]});
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[12345n,1]});
    for(const index of [-1,0.5,5,999]){
      const changed=structuredClone(snapshot!);
      (changed.heap as Record<string,any>)[frame.state.id].entries.index=index;
      expect(()=>restore(changed,{source})).toThrow();
    }
    return;
  }
  throw new Error('No BigInt cost checkpoint');
});
