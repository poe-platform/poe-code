import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, dump, run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

const conversions = [
  {name: "encodeURI", input: "a b/é", expected: "a%20b/%C3%A9"},
  {name: "encodeURIComponent", input: "a b/é", expected: "a%20b%2F%C3%A9"},
  {name: "decodeURI", input: "a%20b%2F%C3%A9", expected: "a b%2Fé"},
  {name: "decodeURIComponent", input: "a%20b%2F%C3%A9", expected: "a b/é"},
  {name: "escape", input: "a b/é", expected: "a%20b/%E9"},
  {name: "unescape", input: "a%20b%2F%E9", expected: "a b/é"},
];

it("preserves URI conversion progress through successive getter checkpoints",async()=>{
  const source=`const log=[];return [encodeURI({
    get [Symbol.toPrimitive](){log.push("exotic");mark(1);return undefined},
    get toString(){log.push("get");mark(2);return ()=>{log.push("call");mark(3);return "a b"}}
  }),log]`;
  const expected={ok:true,returnValue:["a%20b",["exotic","get","call"]]};
  let snapshot;
  for(let stop=1;stop<=3;stop++) {
    const entered=Promise.withResolvers<void>();
    const original=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<stop)throw new Error("Repeated URI hook");
      if(index===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject(expected);}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated URI hook")},"re-issue")}})).toMatchObject(expected);
});

it("restores URI conversion in a persistent realm",async()=>{
  const source=`globalThis.calls=0;globalThis.result=encodeURIComponent({toString(){calls++;for(let i=0;i<30;i++){}return "a/b"}});`;
  const realm=createRealm({budget:new Budget({maxSteps:60})});
  let snapshot;
  try {
    await expect(realm.evaluate(source)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
    expect(Object.values(snapshot.heap).some((node:any)=>node.kind==="reflection-frame" && node.operation==="encodeURIComponent")).toBe(true);
  } finally {await realm.close();}
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot});
    try {expect(await restored.evaluate("return [calls,result];")).toMatchObject({ok:true,returnValue:[1,"a%2Fb"]});}
    finally {await restored.close();}
  }
});

it.each(conversions)("resumes $name inside input conversion without repeating its effects", async ({name,input,expected}) => {
  const source = `const log=[];return [${name}({toString(){log.push("convert");mark();return ${JSON.stringify(input)}}}),log];`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {original.resume(); expect(await original).toMatchObject({ok:true,returnValue:[expected,["convert"]]});}
  for (let cycle=0;cycle<2;cycle++) expect(await run(source, {snapshot, bindings: {
    mark: declareHostOperation(() => {throw new Error("Repeated URI conversion");}, "re-issue")
  }})).toMatchObject({ok:true,returnValue:[expected,["convert"]]});
  if (name === "encodeURI") for (const change of ["cursor", "text", "primitive", "result", "conversion"]) {
    const invalid=structuredClone(snapshot), heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind === "reflection-frame" && node.operation === name);
    const progress=heap[frame.state.id].entries;
    if (change === "cursor") progress.index=1;
    if (change === "text") progress.text="completed";
    if (change === "primitive") progress.primitive="completed";
    if (change === "result") progress.result="completed";
    if (change === "conversion") heap[progress.conversion.id].entries.index=2;
    expect(()=>restore(invalid,{source,bindings:{mark:()=>{}}}),change).toThrow(SnapshotValidationError);
  }
});

it.each(conversions)("retains $name primitive conversion when string admission fails",async ({name})=>{
  const source=`return ${name}({toString(){mark();return 10n**100n}})`;
  const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot,bindings:{mark}}))
    .toMatchObject({ok:true,returnValue:"1"+"0".repeat(100)});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {name:"encodeURI",expected:"%C4%80".repeat(30)},
  {name:"encodeURIComponent",expected:"%C4%80".repeat(30)},
  {name:"escape",expected:"%u0100".repeat(30)}
])("retains $name output when string admission fails",async ({name,expected})=>{
  const source=`return ${name}({toString(){mark();return "Ā".repeat(30)}})`;
  const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});
  expect(mark).toHaveBeenCalledOnce();
  for(const change of ["result","input"]) {
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===name);
    const progress=heap[frame.state.id].entries;
    if(change==="result")progress.result="changed";
    else {progress.text="\ud800";progress.index=1;}
    expect(()=>restore(invalid,{source,bindings:{mark}}),change).toThrow(SnapshotValidationError);
  }
});

it.each([
  {name:"bound",call:'encodeURIComponent.bind(null,{[Symbol.toPrimitive](hint){log.push(hint);mark();return "a/b"}})()',expected:"a%2Fb",log:["string"]},
  {name:"nested",call:'encodeURI({toString(){log.push("outer");return decodeURI({toString(){log.push("inner");mark();return "a%20b"}})}})',expected:"a%20b",log:["outer","inner"]},
  {name:"fallback",call:'unescape({toString(){log.push("string");return {}},valueOf(){log.push("value");mark();return "%41"}})',expected:"A",log:["string","value"]},
  {name:"thrown identity",call:'decodeURI({toString(){mark();throw failure}})',expected:true,log:[]},
  {name:"malformed",call:'decodeURIComponent({toString(){mark();return "%ED%A0%80"}})',expected:"URIError",log:[]},
  {name:"symbol",call:'escape({[Symbol.toPrimitive](){mark();return Symbol()}})',expected:"TypeError",log:[]},
])("resumes $name URI conversion",async ({call,expected,log})=>{
  const source=`const log=[],failure={};let result;try{result=${call}}catch(e){result=e===failure?true:e.name}return [result,log]`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[expected,log]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[expected,log]});
});

it.each(conversions)("advances $name through small step slices", async ({name,input,expected}) => {
  const source = `let calls=0;await 0;return [${name}({toString(){calls++;return ${JSON.stringify(input)}}}),calls];`;
  const initial = run(source);
  let snapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok:true,returnValue:[expected,1]});
  for (let slice=0;slice<40;slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps:3})});
    try {result=await task; break;} catch(error) {expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject({ok:true,returnValue:[expected,1]});
});
