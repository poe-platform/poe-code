import {expect, it} from "vitest";
import {validateGuestHeapNode} from "./guest-heap-validation.js";

it.each(["Function.apply","Reflect.apply","Reflect.construct"])("rejects malformed %s length conversion state", operation => {
  const heap:Record<string,any>={
    1:{kind:"object",entries:{phase:"length-number",property:{kind:"ref",id:2},values:{kind:"ref",id:3},index:0,raw:{kind:"ref",id:2}}},
    2:{kind:"object",entries:{phase:"init"}},
    3:{kind:"array",items:[]}
  };
  const frame={kind:"reflection-frame",operation,phase:"key",key:{kind:"undefined"},property:{kind:"ref",id:2},state:{kind:"ref",id:1}};
  expect(()=>validateGuestHeapNode(frame,heap)).not.toThrow();
  heap[1].entries.conversion=123;
  expect(()=>validateGuestHeapNode(frame,heap)).toThrow();
});
