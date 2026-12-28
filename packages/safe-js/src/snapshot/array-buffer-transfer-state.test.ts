import {expect,it} from "vitest";
import {validateGuestHeapNode} from "./guest-heap-validation.js";

it.each([false,true])("checks buffer transfer state with saved callback: %s",callback=>{
  const heap:Record<string,any>={
    1:{kind:"object",entries:{phase:"length",index:0}},2:{kind:"object",entries:{}},
    3:{kind:"intrinsic",id:'["Number"]'},4:{kind:"array",items:[]},5:{kind:"guest-generator"}
  };
  const frame={kind:"reflection-frame",operation:"ArrayBuffer.transfer",phase:"key",key:{kind:"undefined"},property:{kind:"ref",id:2},state:{kind:"ref",id:1},
    ...(callback?{call:{callee:{kind:"ref",id:3},thisValue:{kind:"undefined"},args:{kind:"ref",id:4},frame:{kind:"ref",id:5}}}:{})};
  expect(()=>validateGuestHeapNode(frame,heap)).not.toThrow();
  for(const progress of [{phase:"unknown",index:0},{phase:"copy",index:2,count:1,length:1,result:{kind:"ref",id:2}},{phase:"prototype",index:0,length:1,count:1}]){
    const changed=structuredClone(heap);changed[1].entries=progress;
    expect(()=>validateGuestHeapNode(frame,changed)).toThrow();
  }
});
