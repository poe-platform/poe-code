import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each([
  ["Locale",64,`return new Intl.Locale("en",{language:"zh",script:"Hans",region:"CN",variants:"fonipa-fonupa",get calendar(){mark();return "gregory"},collation:"phonebk",hourCycle:"h23",caseFirst:"lower",numeric:true,numberingSystem:"latn"}).toString()`],
  ["Number",64,`return (1/3).toLocaleString("en",{get minimumFractionDigits(){mark();return 80},maximumFractionDigits:80})`],
  ["BigInt",64,`return (123456789012345678901234567890123456789012345678901234567890123456789n).toLocaleString("en",{get useGrouping(){mark();return true}})`],
  ["Invalid Date",8,`mark();return new Date(NaN).toLocaleString(undefined,{get timeZone(){throw new Error("unread")}})`],
  ["Date-only",40,`return new Date(0).toLocaleDateString("en",{weekday:"long",year:"numeric",month:"long",day:"numeric",timeZoneName:"long",get timeZone(){mark();return "Australia/Eucla"}})`],
  ["Time-only",40,`return new Date(0).toLocaleTimeString("en",{timeStyle:"full",get timeZone(){mark();return "Australia/Eucla"}})`],
  ["Date",48,`return new Date(0).toLocaleString("en",{dateStyle:"full",timeStyle:"full",get timeZone(){mark();return "America/Los_Angeles"}})`],
] as const)("retains %s output after string admission fails",async(_kind,stringLength,source)=>{
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);expect((expected.returnValue as string).length).toBeGreaterThan(stringLength);
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected.returnValue});
  expect(mark).toHaveBeenCalledOnce();
  const frame=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="reflection-frame"&&["Intl.Locale.create","Number.toLocaleString","BigInt.toLocaleString","Date.toLocaleString","Date.toLocaleDateString","Date.toLocaleTimeString"].includes(node.operation)) as any;
  expect(frame).toBeDefined();
  const state=snapshot.heap[frame.state.id].entries;
  const resultState=frame.operation==="Intl.Locale.create"?snapshot.heap[state.tag.id].entries:state;
  expect(resultState.phase).toBe("result");
  delete resultState[frame.operation==="Intl.Locale.create"?"tag":"result"];
  await expect(run(source,{snapshot,bindings:{mark}})).rejects.toThrow();
});

it.each(["not_a_valid_locale!!!","EN-us"])("rejects a completed Locale tag outside its canonical form: %s",async tag=>{
  const source=`return new Intl.Locale("en",{calendar:"gregory",collation:"phonebk",hourCycle:"h23",caseFirst:"lower",numeric:true,numberingSystem:"latn"}).toString()`;
  const task=run(source,{budget:new Budget({stringLength:32})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  const frame=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="reflection-frame"&&node.operation==="Intl.Locale.create") as any;
  const progress=snapshot.heap[snapshot.heap[frame.state.id].entries.tag.id].entries;
  expect(progress.phase).toBe("result");progress.tag=tag;
  await expect(run(source,{snapshot})).rejects.toMatchObject({name:"SnapshotValidationError"});
});

it("rejects a completed invalid Date result with different text",async()=>{
  const source=`return new Date(NaN).toLocaleString()`;
  const task=run(source,{budget:new Budget({stringLength:8})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  const frame=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="reflection-frame"&&node.operation==="Date.toLocaleString") as any;
  const progress=snapshot.heap[frame.state.id].entries;
  expect(progress.phase).toBe("result");progress.result="Different text";
  await expect(run(source,{snapshot})).rejects.toMatchObject({name:"SnapshotValidationError"});
});
