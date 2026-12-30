import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"parseInt string", call:'parseInt({toString(){calls++;return "12"}},10)', value:12},
  {name:"parseInt radix", call:'parseInt("12",{valueOf(){calls++;return 10}})', value:12},
  {name:"parseFloat string", call:'parseFloat({toString(){calls++;return "12.5"}})', value:12.5}
])("retains $name conversion through one-step checkpoints", async ({call,value}) => {
  const source = `let calls=0;await 0;const value=${call};return [value,calls]`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok:true,returnValue:[value,1]});
  for (let slice=0; slice<160; slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try {result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[value,1]});
});

it.each([
  {name:"ordered radix", call:'parseInt({toString(){log.push("string");return "11"}},{valueOf(){log.push("radix");return 2}})', expected:[3,["string","radix"]]},
  {name:"Number alias", call:'Number.parseFloat({get toString(){log.push("get");return ()=>"1.5"}})', expected:[1.5,["get"]]},
  {name:"bound parser", call:'parseInt.bind(null,{[Symbol.toPrimitive](hint){log.push(hint);return "11"}},2)()', expected:[3,["string"]]},
  {name:"nested parser", call:'parseInt({toString(){log.push("outer");return ""+parseInt({toString(){log.push("inner");return "12"}})}})', expected:[12,["outer","inner"]]},
  {name:"throwing radix", call:'parseInt({toString(){log.push("string");return "12"}},{valueOf(){log.push("radix");throw 7}})', expected:[7,["string","radix"]]},
  {name:"symbol input", call:'parseInt({[Symbol.toPrimitive](){log.push("input");return Symbol()}},{valueOf(){log.push("radix");return 10}})', expected:["TypeError",["input"]]},
  {name:"Proxy getter", call:'parseFloat(new Proxy({toString(){log.push("call");return "3.5"}},{get(t,k,r){log.push(String(k));return Reflect.get(t,k,r)}}))', expected:[3.5,["Symbol(Symbol.toPrimitive)","toString","call"]]}
])("preserves numeric parser effects: $name", async ({call,expected}) => {
  const source=`const log=[];await 0;try{return [${call},log]}catch(e){return [e.name??e,log]}`;
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)), result, forked=false;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<180;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    if(!forked && Object.values(snapshot.heap??{}).some(value=>{
      const frame=value as {kind:string;operation:string};
      return frame.kind==="reflection-frame" && (frame.operation==="parseInt"||frame.operation==="parseFloat");
    })){
      forked=true;
      for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:expected});
    }
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
  expect(forked).toBe(true);
});


it.each(["parseInt", "parseFloat"])("retains %s input conversion when string admission fails", async parser => {
  const source = `return ${parser}({toString(){mark();return 10n**100n}})`;
  const mark = vi.fn();
  const task = run(source, {bindings:{mark}, budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  expect(mark).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let fork=0; fork<2; fork++)
    expect(await run(source, {snapshot, bindings:{mark}})).toMatchObject({ok:true,returnValue:1e100});
  expect(mark).toHaveBeenCalledOnce();
});
