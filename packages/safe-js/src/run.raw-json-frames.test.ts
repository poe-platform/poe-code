import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it("restores raw JSON text conversion without repeating the hook",async()=>{
  const source=`let calls=0;const raw=JSON.rawJSON({toString(){calls++;mark();return '123';}});return [JSON.stringify(raw),calls,Object.isFrozen(raw),Object.getPrototypeOf(raw)===null];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try {
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:['123',1,true,true]});expect(mark).not.toHaveBeenCalled();
    }
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:['123',1,true,true]});}
});

it("advances raw JSON text admission through fresh one-step budgets",async()=>{
  const source=`const raw=JSON.rawJSON('12345678901234567890');return raw.rawJSON;`;
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<80;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'12345678901234567890'});
});

it.each(['exotic-get','exotic-call','ordinary-get','ordinary-call'])("restores raw JSON coercion at %s",async stage=>{
  const source=`const events=[];function hit(label){events.push(label);mark(label);}
    const input=new Proxy({}, {get(target,key){if(key===Symbol.toPrimitive){hit('exotic-get');return ${stage.startsWith('exotic') ? "()=>{hit('exotic-call');return 'true';}" : "undefined"};}
      if(key==='toString'){hit('ordinary-get');return ()=>{hit('ordinary-call');return 'true';};}}});
    const raw=JSON.rawJSON(input);return [raw.rawJSON,events];`;
  const events=stage.startsWith('exotic') ? ['exotic-get','exotic-call'] : ['exotic-get','ordinary-get','ordinary-call'];
  const entered=Promise.withResolvers<void>();const mark=vi.fn((label:string)=>{if(label===stage)entered.resolve();});const original=run(source,{bindings:{mark}});
  try {
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const restored=vi.fn();expect(await run(source,{snapshot,bindings:{mark:restored}})).toMatchObject({ok:true,returnValue:['true',events]});
      expect(restored.mock.calls.flat()).toEqual(events.slice(mark.mock.calls.length));
    }
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:['true',events]});}
});

it.each(['[1]',' 1','"\\ud800"'])("retains syntax and exact text after budget restoration: %s",async text=>{
  const source=`try{return JSON.rawJSON(input).rawJSON;}catch(error){return error.name;}`;
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,bindings:{input:text},budget:new Budget({maxSteps:2})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:text.startsWith('"') ? text : 'SyntaxError'});
});
