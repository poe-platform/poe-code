import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {stringifyJson} from "./interp/globals/json-stringify.js";
import {createReflectionFrame} from "./interp/reflection-frame.js";

it.each([
  {name:"final output",value:"1",key:"a",extra:",b:2,c:3",expected:'{"a":1,"b":2,"c":3}',calls:4},
  {name:"escaped value",value:JSON.stringify("\0\0\0"),key:"a",extra:"",expected:'{"a":"\\u0000\\u0000\\u0000"}',calls:2},
  {name:"escaped key",value:"1",key:"\0\0\0",extra:"",expected:'{"\\u0000\\u0000\\u0000":1}',calls:2},
  {name:"lone surrogates",value:JSON.stringify("\ud800\ud800"),key:"a",extra:"",expected:'{"a":"\\ud800\\ud800"}',calls:2}
])("retains JSON.stringify $name after repeated string budget failures", async ({value,key,extra,expected,calls}) => {
  const source=`effect();let reads=0,calls=0;const result=JSON.stringify({get [${JSON.stringify(key)}](){reads++;return ${value};}${extra}},function(k,v){calls++;return v});return [result,reads,calls]`;
  const effect=vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure=0;failure<2;failure++) {
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:10})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:100})}))
      .toMatchObject({ok:true,returnValue:[expected,1,calls]});
  expect(effect).toHaveBeenCalledOnce();
});

it("does not charge a quoted character twice after its length admission fails", async () => {
  const input="\0\0\0",normal=new Budget();
  const expected=await stringifyJson(input,undefined,undefined,normal);
  const frame=createReflectionFrame("JSON.stringify"),limited=new Budget({stringLength:10});
  await expect(stringifyJson(input,undefined,undefined,limited,{stack:[],thisValue:undefined,reflectionFrame:frame}))
    .rejects.toMatchObject({budget:"stringLength"});
  const resumed=new Budget();
  expect(await stringifyJson(input,undefined,undefined,resumed,{stack:[],thisValue:undefined,reflectionFrame:frame})).toBe(expected);
  expect(limited.stepsUsed+resumed.stepsUsed).toBe(normal.stepsUsed);
});
