import {expect,it,vi} from "vitest";
import {callStringMethod} from "./interp/methods/string.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";

it.each([
  {method:"anchor",result:'<a name="&quot;">x</a>',attribute:true},
  {method:"big",result:"<big>x</big>"},{method:"blink",result:"<blink>x</blink>"},
  {method:"bold",result:"<b>x</b>"},{method:"fixed",result:"<tt>x</tt>"},
  {method:"fontcolor",result:'<font color="&quot;">x</font>',attribute:true},
  {method:"fontsize",result:'<font size="&quot;">x</font>',attribute:true},
  {method:"italics",result:"<i>x</i>"},{method:"link",result:'<a href="&quot;">x</a>',attribute:true},
  {method:"small",result:"<small>x</small>"},{method:"strike",result:"<strike>x</strike>"},
  {method:"sub",result:"<sub>x</sub>"},{method:"sup",result:"<sup>x</sup>"},
])("resumes String.$method conversions",async({method,result,attribute})=>{
  const source=`const log=[];return [String.prototype.${method}.call({toString(){log.push("receiver");mark(1);return "x"}},
    {get [Symbol.toPrimitive](){log.push("get");mark(2);return hint=>{log.push(hint);mark(3);return '\\"'}}}),log]`;
  const expected={ok:true,returnValue:[result,attribute?["receiver","get","string"]:["receiver"]]};let snapshot;
  for(const stop of attribute?[1,2,3]:[1]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated HTML conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances HTML character charges through small step slices",async()=>{
  const source=`await 0;return "abcdef".bold()`;
  const expected={ok:true,returnValue:"<b>abcdef</b>"};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("retains escaped HTML output across output admission failure",async()=>{
  const source=`return "x".link({toString(){mark();return '\\"'.repeat(20)}})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:'<a href="'+"&quot;".repeat(20)+'">x</a>'});
  expect(mark).toHaveBeenCalledOnce();
  for(const key of ["result","index","attribute","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="String.link");
    const state=heap[frame.state.id].entries;
    if(key==="result")state.result="wrong";
    if(key==="index")state.index=0;
    if(key==="attribute")state.attribute="other";
    if(key==="phase")state.phase="apply";
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});


it.each(["receiver","attribute"])("retains HTML %s primitive at string admission",async kind=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const source=kind==="receiver"?`return String.prototype.bold.call(${value})`:`return "x".link(${value})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const text="123456789012345678901234567890123456789012345678901234567890123456789";
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:kind==="receiver"?`<b>${text}</b>`:`<a href="${text}">x</a>`});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {value:"undefined",expected:'<a href="undefined">x</a>'},
  {value:"null",expected:'<a href="null">x</a>'},
  {value:"1n",expected:'<a href="1">x</a>'},
  {value:"Symbol()",expected:"TypeError"},
])("restores HTML attribute conversion returning $value",async({value,expected})=>{
  const source=`try{return "x".link({toString(){mark();return ${value}}})}catch(e){return e.name}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated attribute")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("preserves direct HTML call behavior and ignored attributes",async()=>{
  await expect(callStringMethod("x","link",[],new Budget())).resolves.toBe('<a href="undefined">x</a>');
  await expect(callStringMethod("x","bold",[Symbol()],new Budget())).resolves.toBe("<b>x</b>");
  await expect(callStringMethod("x","link",[Symbol()],new Budget())).rejects.toThrow(TypeError);
});

it("restores nested HTML calls",async()=>{
  const source=`return String.prototype.italics.call({toString(){return "x".link({toString(){mark();return '\\"'}})}})`;
  const expected={ok:true,returnValue:'<i><a href="&quot;">x</a></i>'};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested attribute")},"re-issue")}})).toMatchObject(expected);
});

it("restores an aliased HTML method in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.link;String.prototype.link=()=>"changed";
      globalThis.result=original.call("x",{toString(){calls++;for(let i=0;i<30;i++){}return "y"}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"x".link()];`)).toMatchObject({ok:true,returnValue:[1,'<a href="y">x</a>',"changed"]});}
    finally{await restored.close();}
  }
});
