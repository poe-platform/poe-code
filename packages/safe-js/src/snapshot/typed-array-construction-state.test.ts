import {Budget,dump,run} from "../index.js";
import {validateDumpEnvelope} from "./validation.js";
import {expect,it} from "vitest";
import {validateGuestHeapNode} from "./guest-heap-validation.js";

it.each([false,true])("checks typed-array construction state with callback: %s",callback=>{
  const heap:Record<string,any>={
    1:{kind:"object",entries:{phase:"element-number",values:{kind:"ref",id:2},index:0,length:1,current:7,prototype:{kind:"ref",id:3},result:{kind:"ref",id:4},conversion:{kind:"ref",id:8}}},
    2:{kind:"array",items:[]},3:{kind:"object",entries:{}},4:{kind:"typedarray",arrayType:"Uint8Array",length:1},
    5:{kind:"intrinsic",id:'["Number"]'},6:{kind:"array",items:[]},7:{kind:"guest-generator"},
    8:{kind:"object",entries:{phase:"ordinary-call",index:0,hook:{kind:"ref",id:5},fallback:{kind:"undefined"},visited:true}}
  };
  const frame={kind:"reflection-frame",operation:"Uint8Array.create",phase:"key",key:{kind:"undefined"},property:{kind:"ref",id:3},state:{kind:"ref",id:1},
    ...(callback?{call:{callee:{kind:"ref",id:5},thisValue:{kind:"undefined"},args:{kind:"ref",id:6},frame:{kind:"ref",id:7}}}:{})};
  expect(()=>validateGuestHeapNode(frame,heap)).not.toThrow();
  for(const change of ["phase","position","result","type"]){
    const saved=structuredClone(heap);
    if(change==="phase")saved[1].entries.phase="unknown";
    if(change==="position")saved[1].entries.index=1;
    if(change==="result")saved[1].entries.result={kind:"ref",id:3};
    if(change==="type")saved[4].arrayType="Int8Array";
    expect(()=>validateGuestHeapNode(frame,saved),change).toThrow();
  }
});

it("requires a construction invocation for a typed-array frame",async()=>{
  const source="return Reflect.construct(Uint8Array,[[7]])[0];";
  let snapshot;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    const owner=(Object.values(snapshot.heap) as any[]).find(node=>node.kind==="reflection-frame" && node.call?.frame && snapshot.heap[node.call.frame.id]?.operation==="Uint8Array.create");
    if(owner===undefined)continue;
    expect(()=>validateDumpEnvelope(snapshot,{source})).not.toThrow();
    delete owner.call.construct;
    expect(()=>validateDumpEnvelope(snapshot,{source})).toThrow();
    return;
  }
  throw new Error("Missing constructor continuation");
});
