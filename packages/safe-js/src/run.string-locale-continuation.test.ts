import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["toLocaleLowerCase","toLocaleUpperCase"])("resumes %s receiver and locale-list hooks",async method=>{
  const source=`const log=[];return [String.prototype.${method}.call({toString(){log.push("receiver");mark(1);return "${method==="toLocaleLowerCase"?"I":"i"}"}},
    {get length(){log.push("length");mark(2);return 1},get 0(){log.push("item");mark(3);return {toString(){log.push("locale");mark(4);return "tr"}}}}),log]`;
  const expected={ok:true,returnValue:[method==="toLocaleLowerCase"?"ı":"İ",["receiver","length","item","locale"]]};let snapshot;
  for(const stop of [1,2,3,4]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated locale conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("resumes localeCompare operands, locale list and options",async()=>{
  const source=`const log=[];return [Math.sign(String.prototype.localeCompare.call({toString(){log.push("receiver");mark(1);return "a"}},
    {toString(){log.push("comparison");mark(2);return "b"}},
    {get length(){log.push("length");mark(3);return 1},get 0(){log.push("item");mark(4);return {toString(){log.push("locale");mark(5);return "en"}}}},
    {get localeMatcher(){log.push("matcher");mark(6);return {toString(){log.push("matcher-string");mark(7);return "lookup"}}},
     get sensitivity(){log.push("sensitivity");mark(8);return "base"}})),log]`;
  const expected={ok:true,returnValue:[-1,["receiver","comparison","length","item","locale","matcher","matcher-string","sensitivity"]]};let snapshot;
  for(const stop of [1,2,3,4,5,6,7,8]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated locale comparison");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated comparison")},"re-issue")}})).toMatchObject(expected);
});

it.each(["toLocaleLowerCase","toLocaleUpperCase","localeCompare"])("advances %s through small step slices",async method=>{
  const source=method==="localeCompare"?`await 0;return Math.sign("abcdef".localeCompare("abcdeg","en"))`:
    `await 0;return "${method==="toLocaleLowerCase"?"IIIIII":"iiiiii"}".${method}("tr")`;
  const expected={ok:true,returnValue:method==="localeCompare"?-1:method==="toLocaleLowerCase"?"ıııııı":"İİİİİİ"};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("retains expanded locale case output at admission",async()=>{
  const source=`return "İ".repeat(40).toLocaleLowerCase({get length(){mark();return 1},0:"en"})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"i\u0307".repeat(40)});
  expect(mark).toHaveBeenCalledOnce();
});


it.each([
  ["toLocaleLowerCase","receiver"],["toLocaleUpperCase","receiver"],["localeCompare","receiver"],
  ["localeCompare","comparison"],["toLocaleLowerCase","locale"],["toLocaleUpperCase","locale"],
  ["localeCompare","locale"],["localeCompare","option"]
])("retains %s %s primitive before string admission",async(method,position)=>{
  const digits="123456789012345678901234567890123456789012345678901234567890123456789";
  const value=`{toString(){mark();return ${digits}n}}`;
  const receiver=position==="receiver"?value:'"a"';
  const locales=position==="locale"?`[${value}]`:'"en"';
  const args=method==="localeCompare"?`${position==="comparison"?value:'"z"'},${locales},${position==="option"?`{sensitivity:${value}}`:'undefined'}`:locales;
  const source=`try{return String.prototype.${method}.call(${receiver},${args})}catch(e){return e.name}`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const expected=position==="locale"||position==="option"?"RangeError":method==="localeCompare"?position==="comparison"?1:-1:digits;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  ['const fn=String.prototype.toLocaleUpperCase.bind("i","tr");return fn()',"İ"],
  ['return await Promise.resolve("i").then(s=>s.toLocaleUpperCase("tr"))',"İ"],
  ['return Math.sign("2".localeCompare("10","en",Object.create({numeric:true})))',-1],
  ['let log="";try{"I".toLocaleLowerCase({length:2,0:"tr",get 1(){log+="later";return "bad_tag"}})}catch(e){return [e.name,log]}',["RangeError","later"]],
] as const)("preserves dispatch and validation through step slices: %s",async(source,expected)=>{
  let snapshot,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
