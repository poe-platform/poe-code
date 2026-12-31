import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"dataSize",limits:{dataSize:10000},input:"'['+'1,'.repeat(999)+'1]'",result:"result.length",expected:1000},
  {name:"arrayLength",limits:{arrayLength:2},input:"'[1,2,3]'",result:"result.length",expected:3},
  {name:"callDepth",limits:{maxCallDepth:8},input:"'['.repeat(12)+'1'+']'.repeat(12)",result:"result",expected:Array.from({length:12}).reduce(value => [value],1 as any)}
])("recovers JSON admission after repeated $name failures without repeating coercion", async ({name,limits,input,result,expected}) => {
  const source = `effect();let calls=0;const input={toString(){calls++;return ${input};}};const result=JSON.parse(input);return [${result},calls];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings:{effect}, budget:new Budget(limits)});
    await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget:name});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
    const heap = snapshot!.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "JSON.parse");
    expect(heap[frame.state.id].entries.phase).toBe("admit");
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings:{effect}, budget:new Budget({dataSize:200000,arrayLength:10000,maxCallDepth:100})}))
      .toMatchObject({ok:true,returnValue:[expected,1]});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([false,true].flatMap(remove=>[false,true].map(proxy=>({remove,proxy}))))(
  "retains completed JSON reviver property changes during repeated data failures (delete=$remove, proxy=$proxy)", async ({remove,proxy}) => {
  const source = `let calls='',changes=0;const result=JSON.parse('{"first":1,"next":2}',function(key,value){
    calls+=key+',';${proxy ? `if(key==='first')this.next=new Proxy({x:3},{
      defineProperty(t,k,d){changes++;return Reflect.defineProperty(t,k,d);},deleteProperty(t,k){changes++;return Reflect.deleteProperty(t,k);}});` : ""}
    if(key==='${proxy ? "x" : "first"}'){mark();return ${remove ? "undefined" : "9"};}return value;});
    return [${proxy ? "result.next.x,Object.hasOwn(result.next,'x')" : "result.first,Object.hasOwn(result,'first')"},calls,changes];`;
  const original = Budget.prototype.reconcileCompileData;
  let snapshot: RunSnapshot | undefined;
  let marks = 0;
  for (let failure = 0; failure < 2; failure++) {
    let armed = snapshot !== undefined;
    const check = vi.spyOn(Budget.prototype,"reconcileCompileData").mockImplementation(function(value,...args) {
      if (armed && new Error().stack?.includes("at parseJson (")) {
        armed = false;
        return original.call(this,1e9,...args);
      }
      return original.call(this,value,...args);
    });
    const task = run(source,{snapshot,budget:new Budget({dataSize:100000}),bindings:{mark:()=>{marks++;armed=true;}}});
    try {await expect(task).rejects.toMatchObject({budget:"dataSize"});}
    finally {check.mockRestore();}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
    expect(marks).toBe(1);
  }
  for (let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,budget:new Budget({dataSize:100000}),bindings:{mark:()=>{throw new Error("Repeated reviver");}}}))
      .toMatchObject({ok:true,returnValue:[remove ? undefined : 9,!remove,proxy ? "first,x,next,," : "first,next,,",proxy ? 1 : 0]});
  const invalid=structuredClone(snapshot!);
  const heap=invalid.heap as Record<string,any>;
  const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="JSON.parse");
  heap[frame.state.id].entries.result=7;
  expect(()=>restore(invalid,{source})).toThrow("Unexpected pending JSON reviver property change");
});
