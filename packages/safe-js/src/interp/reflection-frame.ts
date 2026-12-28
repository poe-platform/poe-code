import type {Budget} from "./budget.js";
import {mapSavedCall,type SavedCall} from "./iterator-consumer-state.js";
import {toPropertyKey} from "./property-key.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import type {PrimitiveConversionState} from "./string-coercion.js";
import type {SandboxCallContext,SandboxClosure,SandboxValue} from "./values.js";

export const reflectionPaths = {
  "Eval.parse": ["eval"],
  "AsyncGenerator.next": ["%AsyncGeneratorPrototype%", "next"],
  "AsyncGenerator.return": ["%AsyncGeneratorPrototype%", "return"],
  "AsyncGenerator.throw": ["%AsyncGeneratorPrototype%", "throw"],
  "Function.create": ["Function"],
  "AsyncFunction.create": ["AsyncFunction"],
  "GeneratorFunction.create": ["GeneratorFunction"],
  "AsyncGeneratorFunction.create": ["AsyncGeneratorFunction"],
  "String.create": ["String"],
  "Number.create": ["Number"],
  "BigInt.create": ["BigInt"],
  "Boolean.create": ["Boolean"],
  "DisposableStack.use": ["DisposableStack", "prototype", "use"],
  "AsyncDisposableStack.use": ["AsyncDisposableStack", "prototype", "use"],
  "DisposableStack.dispose": ["DisposableStack", "prototype", "dispose"],
  "AsyncDisposableStack.disposeAsync": ["AsyncDisposableStack", "prototype", "disposeAsync"],
  "Promise.create": ["Promise"],
  "Float32Array.create": ["Float32Array"],
  "Uint8Array.create": ["Uint8Array"],
  "Int8Array.create": ["Int8Array"],
  "Uint8ClampedArray.create": ["Uint8ClampedArray"],
  "Int16Array.create": ["Int16Array"],
  "Uint16Array.create": ["Uint16Array"],
  "Int32Array.create": ["Int32Array"],
  "Uint32Array.create": ["Uint32Array"],
  "Float64Array.create": ["Float64Array"],
  "BigInt64Array.create": ["BigInt64Array"],
  "BigUint64Array.create": ["BigUint64Array"],
  "Float16Array.create": ["Float16Array"],
  "ArrayBuffer.resize": ["ArrayBuffer", "prototype", "resize"],
  "SharedArrayBuffer.grow": ["SharedArrayBuffer", "prototype", "grow"],
  "ArrayBuffer.slice": ["ArrayBuffer", "prototype", "slice"],
  "DataView.create": ["DataView"],
  "ArrayBuffer.create": ["ArrayBuffer"],
  "SharedArrayBuffer.slice": ["SharedArrayBuffer", "prototype", "slice"],
  "SharedArrayBuffer.create": ["SharedArrayBuffer"],
  "ArrayBuffer.transfer": ["ArrayBuffer", "prototype", "transfer"],
  "ArrayBuffer.transferToFixedLength": ["ArrayBuffer", "prototype", "transferToFixedLength"],
  "Map.create": ["Map"],
  "Set.create": ["Set"],
  "Promise.all": ["Promise", "all"],
  "Promise.allSettled": ["Promise", "allSettled"],
  "Promise.any": ["Promise", "any"],
  "Promise.race": ["Promise", "race"],
  "Promise.resolve": ["Promise", "resolve"],
  "Promise.catch": ["Promise", "prototype", "catch"],
  "Promise.prototype.finally": ["Promise", "prototype", "finally"],
  "RegExp.create": ["RegExp"],
  "String.match": ["String", "prototype", "match"],
  "String.search": ["String", "prototype", "search"],
  "String.matchAll": ["String", "prototype", "matchAll"],
  "String.split": ["String", "prototype", "split"],
  "RegExp.match": ["RegExp", "prototype", {symbol: "match"}],
  "RegExpIterator.next": ["%RegExpStringIteratorPrototype%", "next"],
  "RegExp.matchAll": ["RegExp", "prototype", {symbol: "matchAll"}],
  "RegExp.split": ["RegExp", "prototype", {symbol: "split"}],
  "RegExp.compile": ["RegExp", "prototype", "compile"],
  "RegExp.search": ["RegExp", "prototype", {symbol: "search"}],
  "RegExp.replace": ["RegExp", "prototype", {symbol: "replace"}],
  "String.replace": ["String", "prototype", "replace"],
  "String.replaceAll": ["String", "prototype", "replaceAll"],
  "RegExp.exec": ["RegExp", "prototype", "exec"],
  "RegExp.test": ["RegExp", "prototype", "test"],
  "Function.apply": ["%FunctionPrototype%", "apply"],
  "Function.bind": ["%FunctionPrototype%", "bind"],
  "Reflect.apply": ["Reflect", "apply"],
  "Reflect.construct": ["Reflect", "construct"],
  "Array.sort": ["Array", "prototype", "sort"],
  "Array.fromAsync": ["Array", "fromAsync"],
  "Array.toSorted": ["Array", "prototype", "toSorted"],
  "Array.includes": ["Array", "prototype", "includes"],
  "Array.indexOf": ["Array", "prototype", "indexOf"],
  "Array.lastIndexOf": ["Array", "prototype", "lastIndexOf"],
  "Array.at": ["Array", "prototype", "at"],
  "Array.splice": ["Array", "prototype", "splice"],
  "Array.slice": ["Array", "prototype", "slice"],
  "Array.concat": ["Array", "prototype", "concat"],
  "Array.toReversed": ["Array", "prototype", "toReversed"],
  "Array.toSpliced": ["Array", "prototype", "toSpliced"],
  "Array.with": ["Array", "prototype", "with"],
  "Array.fill": ["Array", "prototype", "fill"],
  "ArrayIterator.next": ["%ArrayIteratorPrototype%", "next"],
  "StringIterator.next": ["%StringIteratorPrototype%", "next"],
  "Array.copyWithin": ["Array", "prototype", "copyWithin"],
  "Array.push": ["Array", "prototype", "push"],
  "Array.pop": ["Array", "prototype", "pop"],
  "Array.shift": ["Array", "prototype", "shift"],
  "Array.unshift": ["Array", "prototype", "unshift"],
  "Array.reverse": ["Array", "prototype", "reverse"],
  "Array.map": ["Array", "prototype", "map"],
  "Array.filter": ["Array", "prototype", "filter"],
  "Array.find": ["Array", "prototype", "find"],
  "Array.findIndex": ["Array", "prototype", "findIndex"],
  "Array.findLast": ["Array", "prototype", "findLast"],
  "Array.findLastIndex": ["Array", "prototype", "findLastIndex"],
  "Array.some": ["Array", "prototype", "some"],
  "Array.every": ["Array", "prototype", "every"],
  "Array.reduce": ["Array", "prototype", "reduce"],
  "Array.reduceRight": ["Array", "prototype", "reduceRight"],
  "Array.forEach": ["Array", "prototype", "forEach"],
  "Array.toLocaleString": ["Array", "prototype", "toLocaleString"],
  "Array.flat": ["Array", "prototype", "flat"],
  "Array.flatMap": ["Array", "prototype", "flatMap"],

  "instanceof": ["%FunctionPrototype%", {symbol: "hasInstance"}],
  "Function.hasInstance": ["%FunctionPrototype%", {symbol: "hasInstance"}],
  "Object.keys":["Object","keys"],"Object.values":["Object","values"],"Object.entries":["Object","entries"],
  "Object.getOwnPropertyNames":["Object","getOwnPropertyNames"],"Object.getOwnPropertySymbols":["Object","getOwnPropertySymbols"],
  "Object.getOwnPropertyDescriptor":["Object","getOwnPropertyDescriptor"],"Object.getOwnPropertyDescriptors":["Object","getOwnPropertyDescriptors"],
  "Object.hasOwn":["Object","hasOwn"],"Object.isExtensible":["Object","isExtensible"],
  "Object.getPrototypeOf":["Object","getPrototypeOf"],"Object.setPrototypeOf":["Object","setPrototypeOf"],
  "Object.seal":["Object","seal"],"Object.freeze":["Object","freeze"],
  "Object.isSealed":["Object","isSealed"],"Object.isFrozen":["Object","isFrozen"],
  "Object.preventExtensions":["Object","preventExtensions"],
  "Object.__proto__.get": ["Object", "prototype", "__proto__", "get"],
  "Object.__proto__.set": ["Object", "prototype", "__proto__", "set"],
  "Object.assign":["Object","assign"],
  "Object.defineProperty":["Object","defineProperty"],
  "Reflect.ownKeys":["Reflect","ownKeys"],"Reflect.getOwnPropertyDescriptor":["Reflect","getOwnPropertyDescriptor"],
  "Reflect.get":["Reflect","get"],"Reflect.has":["Reflect","has"],"Reflect.isExtensible":["Reflect","isExtensible"],
  "Reflect.getPrototypeOf":["Reflect","getPrototypeOf"],"Reflect.setPrototypeOf":["Reflect","setPrototypeOf"],
  "Reflect.preventExtensions":["Reflect","preventExtensions"],"Reflect.deleteProperty":["Reflect","deleteProperty"],
  "Reflect.defineProperty":["Reflect","defineProperty"],"Reflect.set":["Reflect","set"]
} as const;
export type ReflectionOperation=keyof typeof reflectionPaths | "Proxy.apply" | "Proxy.construct" | "Bound.construct" | "Class.construct" | "Import" | "Promise.fulfill" | "Promise.aggregate" | "Promise.finally" | "AsyncCleanup" | "Scope.dispose" | "Class.heritage" | "Class.key" | "AsyncGenerator.resume";
// These operations retain their own progress when a step limit interrupts native work.
export const budgetCheckpointOperations: ReadonlySet<string> = new Set([
  "ArrayBuffer.resize", "SharedArrayBuffer.grow", "SharedArrayBuffer.slice",
  "DataView.create", "SharedArrayBuffer.create", "ArrayBuffer.slice", "ArrayBuffer.create", "ArrayBuffer.transfer", "ArrayBuffer.transferToFixedLength",
  "Float32Array.create",
  "Uint8Array.create",
  "Int8Array.create",
  "Uint8ClampedArray.create",
  "Int16Array.create",
  "Uint16Array.create",
  "Int32Array.create",
  "Uint32Array.create",
  "Float64Array.create",
  "BigInt64Array.create",
  "BigUint64Array.create",
  "Float16Array.create",

  "Object.__proto__.get", "Object.__proto__.set",
  "Object.seal", "Object.freeze", "Object.isSealed", "Object.isFrozen",
  "Object.assign",
  "Object.hasOwn", "Object.getOwnPropertyDescriptor", "Reflect.getOwnPropertyDescriptor", "Reflect.deleteProperty",
  "Object.isExtensible", "Reflect.isExtensible", "Object.getPrototypeOf", "Reflect.getPrototypeOf",
  "Object.preventExtensions", "Reflect.preventExtensions", "Object.setPrototypeOf", "Reflect.setPrototypeOf",
  "Object.keys", "Object.values", "Object.entries",
  "Eval.parse",
  "Reflect.ownKeys", "Object.getOwnPropertyNames", "Object.getOwnPropertySymbols", "Object.getOwnPropertyDescriptors",
  "Function.apply", "Reflect.apply", "Reflect.construct",
  "Function.create", "AsyncFunction.create", "GeneratorFunction.create", "AsyncGeneratorFunction.create",
  "Promise.create", "Proxy.construct", "Proxy.apply",
  "String.create", "Number.create", "Boolean.create", "BigInt.create",
  "Map.create", "Set.create", "Class.construct", "ArrayIterator.next", "StringIterator.next", "Promise.fulfill", "Promise.catch", "Promise.prototype.finally", "Promise.finally",
  "instanceof", "Function.hasInstance", "Object.defineProperty", "Reflect.defineProperty",
  "Reflect.get", "Reflect.has", "Reflect.set",
  "Promise.all", "Promise.allSettled", "Promise.race", "Promise.any",
  "Array.fill", "Array.copyWithin", "Array.push", "Array.map", "Array.filter", "Array.find",
  "Array.findIndex", "Array.findLast", "Array.findLastIndex", "Array.some", "Array.every",
  "Array.reduce", "Array.reduceRight", "Array.forEach", "Array.flatMap"
]);
export type ReflectionFrame<T=SandboxValue>={
  operation:ReflectionOperation;phase:"key"|"read";key:T;property:T;state:T;
  conversion?:PrimitiveConversionState<T>;call?:SavedCall<T>;aggregate?:T;returnValue?:T;
};
export const reflectionMethods=new WeakMap<SandboxClosure,ReflectionOperation>();
export const reflectionFrames=new WeakSet<object>();
export function createReflectionFrame(operation:ReflectionOperation):ReflectionFrame {
  const frame:ReflectionFrame={operation,phase:"key",key:undefined,property:{phase:"init"},state:undefined};
  reflectionFrames.add(frame);return frame;
}
export function mapReflectionFrame<T,U>(frame:ReflectionFrame<T>,map:(value:T, field?: "construction")=>U):ReflectionFrame<U>{
  return {operation:frame.operation,phase:frame.phase,key:map(frame.key),property:map(frame.property),state:map(frame.state),
    ...(frame.aggregate===undefined?{}:{aggregate:map(frame.aggregate)}),
    ...(frame.returnValue===undefined?{}:{returnValue:map(frame.returnValue)}),
    ...(frame.conversion===undefined?{}:{conversion:{...frame.conversion,hook:map(frame.conversion.hook),property: frame.conversion.property === undefined ? undefined : map(frame.conversion.property)}}),
    ...(frame.call===undefined?{}:{call:mapSavedCall(frame.call,map)})};
}
export function reflectionKey(value:SandboxValue,budget:Budget,context?:SandboxCallContext):string|symbol|Promise<string|symbol>{
  const frame=context?.reflectionFrame;
  if(frame?.phase==="read")return frame.key as string|symbol;
  const conversion=context===undefined || frame===undefined?context:{...context,getProperty:async(value:SandboxValue,key:PropertyKey)=>{
    const result=await context.getProperty!(value,key,context.sourceReference,frame.property as PropertyOperationState);
    frame.property={phase:"init"};return result;
  }};
  const result=toPropertyKey(value,budget,conversion,frame===undefined?undefined:frame.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
  const finish=(key:string|symbol)=>{if(frame!==undefined){frame.key=key;frame.phase="read";frame.property={phase:"init"};delete frame.conversion;}return key;};
  return typeof result==="string" || typeof result==="symbol"?finish(result):result.then(finish);
}
