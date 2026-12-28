import {expect,it} from "vitest";
import {validateGuestHeapNode} from "./guest-heap-validation.js";

it.each([false,true])("validates assignment state with a saved callback: %s",callback=>{
  const heap:Record<string,any>={
    1:{kind:"object",entries:{target:{kind:"ref",id:4},phase:"value",sourceIndex:0,index:0,keys:{kind:"ref",id:3},value:{kind:"undefined"}}},
    2:{kind:"object",entries:{phase:"init"}},
    3:{kind:"array",items:["a"]},
    4:{kind:"object",entries:{}},
    5:{kind:"intrinsic",id:'["Object"]'},
    6:{kind:"array",items:[]},
    7:{kind:"guest-generator"}
  };
  const frame={kind:"reflection-frame",operation:"Object.assign",phase:"key",key:{kind:"undefined"},property:{kind:"ref",id:2},state:{kind:"ref",id:1},
    ...(callback?{call:{callee:{kind:"ref",id:5},thisValue:{kind:"undefined"},args:{kind:"ref",id:6},frame:{kind:"ref",id:7}}}:{})};
  expect(()=>validateGuestHeapNode(frame,heap)).not.toThrow();
  for(const alteration of ["missing","phase","index"]){
    const changed=structuredClone(frame),saved=structuredClone(heap);
    if(alteration==="missing")changed.state={kind:"undefined"} as typeof changed.state;
    if(alteration==="phase")saved[1].entries.phase="unknown";
    if(alteration==="index")saved[1].entries.index=1;
    expect(()=>validateGuestHeapNode(changed,saved),alteration).toThrow();
  }
});
