import type {PrimitiveConversionState} from "./string-coercion.js";
import type {SandboxClosure, SandboxValue} from "./values.js";
import {mapSavedCall, type SavedCall} from "./iterator-consumer-state.js";

export const iteratorHelperPaths = {
  concat: ["Iterator", "concat"], zip: ["Iterator", "zip"], zipKeyed: ["Iterator", "zipKeyed"],
  map: ["%IteratorPrototype%", "map"], filter: ["%IteratorPrototype%", "filter"],
  take: ["%IteratorPrototype%", "take"], drop: ["%IteratorPrototype%", "drop"], flatMap: ["%IteratorPrototype%", "flatMap"],
  chunks: ["%IteratorPrototype%", "chunks"], windows: ["%IteratorPrototype%", "windows"],
  next: ["%IteratorHelperPrototype%", "next"], return: ["%IteratorHelperPrototype%", "return"]
} as const;
export type IteratorHelperOperation = keyof typeof iteratorHelperPaths;
export type IteratorHelperFrame<T = SandboxValue> = {
  operation: IteratorHelperOperation;
  phase: "zip-mode" | "zip-padding" | "zip-keys" | "zip-descriptor" | "zip-input" | "zip-padding-prepare" | "zip-padding-value" | "zip-finish" | "acquire-method" | "acquire-call" | "acquire-next" | "init" | "concat-method" | "concat-open" | "concat-next" | "limit" | "prepare" | "callback" | "inner-method" | "inner-call" | "inner-next" | "next-method" | "next" | "done" | "value" | "close-method" | "close";
  receiver: T; result: T; closeMethod: T; error: T;
  position?: number; checking?: true; visited?: true; checkpoint?: true;
  creation?: T;
  value?: T; inner?: boolean; skipping?: boolean; throwing?: true;
  property?: T;
  conversion?: PrimitiveConversionState<T>;
  call?: SavedCall<T>;
};
export const iteratorHelperMethods = new WeakMap<SandboxClosure, IteratorHelperOperation>();
export const iteratorHelperFrames = new WeakSet<object>();
export const iteratorHelperExecutions = new WeakMap<object, IteratorHelperFrame>();
export function createIteratorHelperFrame(operation: IteratorHelperOperation, receiver: SandboxValue): IteratorHelperFrame {
  const frame: IteratorHelperFrame = {operation, phase:"init", receiver, result:undefined, closeMethod:undefined, error:undefined};
  iteratorHelperFrames.add(frame);
  return frame;
}
export function mapIteratorHelperFrame<T,U>(frame:IteratorHelperFrame<T>,map:(value:T, field?: "construction")=>U):IteratorHelperFrame<U> {
  return {operation:frame.operation,phase:frame.phase,receiver:map(frame.receiver),result:map(frame.result),
    closeMethod:map(frame.closeMethod),error:map(frame.error),
    ...(frame.visited?{visited:true as const}:{}),...(frame.checkpoint?{checkpoint:true as const}:{}),
    ...(frame.position===undefined?{}:{position:frame.position}),...(frame.checking?{checking:true as const}:{}),
    ...(frame.creation===undefined?{}:{creation:map(frame.creation)}),
    ...(frame.value===undefined?{}:{value:map(frame.value)}),...(frame.inner===undefined?{}:{inner:frame.inner}),
    ...(frame.skipping===undefined?{}:{skipping:frame.skipping}),...(frame.throwing?{throwing:true as const}:{}),
    ...(frame.property===undefined?{}:{property:map(frame.property)}),
    ...(frame.conversion===undefined?{}:{conversion:{...frame.conversion,hook:map(frame.conversion.hook),property: frame.conversion.property === undefined ? undefined : map(frame.conversion.property)}}),...(frame.call===undefined?{}:{call:mapSavedCall(frame.call,map)})};
}
