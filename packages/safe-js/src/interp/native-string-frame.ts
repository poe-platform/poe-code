import type {SandboxClosure, SandboxValue} from "./values.js";
import type {IteratorConsumerState} from "./iterator-consumer-state.js";
import type {PrimitiveConversionState} from "./string-coercion.js";

export const nativeStringPaths = {
  "object-to-string": ["Object", "prototype", "toString"],
  "array-to-string": ["Array", "prototype", "toString"],
  "array-join": ["Array", "prototype", "join"],
  "date-to-primitive": ["Date", "prototype", {symbol: "toPrimitive"}],
  "regexp-flags": ["RegExp", "prototype", "flags", "get"],
  "regexp-to-string": ["RegExp", "prototype", "toString"]
} as const;
export type NativeStringMethod = keyof typeof nativeStringPaths;
export type NativeStringFrame<T = SandboxValue> = {
  method: NativeStringMethod;
  phase: "init" | "tag" | "method" | "invoke" | "length" | "length-number" | "separator" | "read" | "value" | "source" | "source-string" | "flags" | "flags-string" | "conversion";
  receiver: T; value: T; text: string; separator: string; index: number; length: number;
  conversion?: PrimitiveConversionState<T>;
  call?: IteratorConsumerState<T>["call"];
};
export const nativeStringMethods = new WeakMap<SandboxClosure, NativeStringMethod>();
export const nativeStringFrames = new WeakSet<object>();
export function createNativeStringFrame(method: NativeStringMethod, receiver: SandboxValue): NativeStringFrame {
  const frame: NativeStringFrame = {method, phase: "init", receiver, value: undefined, text: "", separator: "", index: 0, length: 0};
  nativeStringFrames.add(frame);
  return frame;
}
export function mapNativeStringFrame<T, U>(frame: NativeStringFrame<T>, map: (value: T) => U): NativeStringFrame<U> {
  const {call, conversion, ...data} = frame;
  return {...data, receiver: map(frame.receiver), value: map(frame.value),
    ...(conversion === undefined ? {} : {conversion: {...conversion, hook: map(conversion.hook)}}),
    ...(call === undefined ? {} : {call: {...(call.tail ? {tail: true as const} : {}), ...(call.getter ? {getter: true as const} : {}), callee: map(call.callee), thisValue: map(call.thisValue), args: map(call.args),
      ...(call.frame === undefined ? {} : {frame: map(call.frame)}),
      ...(call.consumer === undefined ? {} : {consumer: map(call.consumer)}),
      ...(call.proxyTarget === undefined ? {} : {proxyTarget: map(call.proxyTarget)})}})};
}
