import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {callStringMethod} from "./interp/methods/string.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it("resumes normalization receiver and form conversions",async()=>{
  const source=`const log=[];return [String.prototype.normalize.call({toString(){log.push("receiver");mark(1);return "e\\u0301"}},
    {get [Symbol.toPrimitive](){log.push("get");mark(2);return hint=>{log.push(hint);mark(3);return "NFC"}}}),log]`;
  const expected={ok:true,returnValue:["é",["receiver","get","string"]]};let snapshot;
  for(let stop=1;stop<=3;stop++){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated normalization conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances normalization through small step slices",async()=>{
  const source=`let calls=0;await 0;return ["é".normalize({toString(){calls++;return "NFD"}}),calls]`;
  const expected={ok:true,returnValue:["e\u0301",1]};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<45;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("retains normalization conversion after expanded output admission fails",async()=>{
  const source=`return "ﷺ".repeat(4).normalize({toString(){mark();return "NFKD"}})`;const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"صلى الله عليه وسلم".repeat(4)});
  expect(mark).toHaveBeenCalledOnce();
  for(const key of ["result","text","form","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="String.normalize");
    const state=heap[frame.state.id].entries;
    if(key==="result")state.result="wrong";
    if(key==="text")state.text="different";
    if(key==="form")state.form="invalid";
    if(key==="phase")state.phase="form";
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});

it.each(["receiver","form"])("retains normalization %s primitive at string admission",async kind=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const source=kind==="receiver"?`return String.prototype.normalize.call(${value})`:`try{return "a".normalize(${value})}catch(e){return e.name}`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:kind==="receiver"?"123456789012345678901234567890123456789012345678901234567890123456789":"RangeError"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {form:'"NFC"',expected:"éﬀ"},{form:'"NFD"',expected:"e\u0301ﬀ"},
  {form:'"NFKC"',expected:"éff"},{form:'"NFKD"',expected:"e\u0301ff"},
  {form:"undefined",expected:"RangeError"},{form:"null",expected:"RangeError"},
  {form:"1n",expected:"RangeError"},{form:"Symbol()",expected:"TypeError"},
])("preserves normalization form conversion returning $form",async({form,expected})=>{
  const source=`try{return "éﬀ".normalize({toString(){mark();return ${form}}})}catch(e){return e.name}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated normalization hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("preserves synchronous direct normalization of primitive inputs",()=>{
  expect(callStringMethod("e\u0301","normalize",[],new Budget())).toBe("é");
  expect(callStringMethod("é","normalize",[undefined],new Budget())).toBe("é");
  expect(()=>callStringMethod("é","normalize",[Symbol()],new Budget())).toThrow(TypeError);
  expect(()=>callStringMethod("é","normalize",["invalid"],new Budget())).toThrow(RangeError);
});

it("restores nested normalization receiver calls",async()=>{
  const source=`return String.prototype.normalize.call({toString(){return String.prototype.normalize.call({toString(){mark();return "e\\u0301"}})}})`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"é"});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated normalization hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:"é"});
});

it("restores an aliased normalize in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.normalize;String.prototype.normalize=()=>"changed";
      globalThis.result=original.call("é",{toString(){calls++;for(let i=0;i<30;i++){}return "NFD"}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"é".normalize()];`)).toMatchObject({ok:true,returnValue:[1,"e\u0301","changed"]});}
    finally{await restored.close();}
  }
});
