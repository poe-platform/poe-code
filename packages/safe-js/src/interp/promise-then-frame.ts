import type {SandboxClosure,SandboxValue} from "./values.js";
import {mapSavedCall,type SavedCall} from "./iterator-consumer-state.js";
export type PromiseThenFrame<T = SandboxValue> = {
  phase:"constructor"|"species"|"capability";
  receiver:T; constructor:T; executor:T;
  call?:SavedCall<T>; property?:T;
};
export const promiseThenMethods=new WeakSet<SandboxClosure>();
export const promiseThenFrames=new WeakSet<object>();
export function createPromiseThenFrame(receiver:SandboxValue):PromiseThenFrame {
  const frame:PromiseThenFrame={phase:"constructor",receiver,constructor:undefined,executor:undefined};
  promiseThenFrames.add(frame);return frame;
}
export function mapPromiseThenFrame<T,U>(frame:PromiseThenFrame<T>,map:(value:T, field?: "construction")=>U):PromiseThenFrame<U> {
  return {phase:frame.phase,receiver:map(frame.receiver),constructor:map(frame.constructor),executor:map(frame.executor),
    ...(frame.property === undefined ? {} : {property: map(frame.property)}),
    ...(frame.call===undefined?{}:{call:mapSavedCall(frame.call,map)})};
}
