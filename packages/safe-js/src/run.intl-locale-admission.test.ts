import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each(["tag","language","script","region","variants","firstDayOfWeek"])("retains Intl.Locale %s primitive at string admission",async position=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const expression=position==="tag"?`new Intl.Locale(${value})`:`new Intl.Locale("en",{${position}:${value}})`;
  const source=`try{return ${expression}}catch(e){return e.name}`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const next=run(source,{snapshot,bindings:{mark},budget:new Budget({maxSteps:1})});
  await expect(next).rejects.toMatchObject({budget:"steps"});
  snapshot=JSON.parse(await dump(next,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"RangeError"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["tag","language","script","region","variants","firstDayOfWeek"])("preserves Intl.Locale %s conversion errors and ordering",async position=>{
  for(const primitive of ['Symbol("x")','undefined','null']){
    const value=`{[Symbol.toPrimitive](hint){log.push(hint);return ${primitive}}}`;
    const input=position==="tag"?`${value},{get language(){log.push("later");return "en"}}`:
      `"en",{${position}:${value},get calendar(){log.push("later");return "gregory"}}`;
    const success=primitive==="null" && (position==="script" || position==="firstDayOfWeek");
    const expected=success?position==="script"?"en-Null-u-ca-gregory":"en-u-ca-gregory-fw-null":primitive.startsWith("Symbol")?"TypeError":"RangeError";
    const log=position==="firstDayOfWeek"?["later","string"]:success?["string","later"]:["string"];
    expect(await run(`const log=[];try{return [new Intl.Locale(${input}).toString(),log]}catch(e){return [e.name,log]}`))
      .toMatchObject({ok:true,returnValue:[expected,log]});
  }
});
