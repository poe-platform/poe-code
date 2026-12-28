import {createDynamicSource} from "../../parse/dynamic-source.js";
import {builtinSources, builtinSourceNames} from "../../parse/function-source.js";
import {createInterpretedClosure} from "../async.js";
import type {Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {getFunctionRealm, inheritExecution, intrinsicRealmContexts} from "../function-realm.js";
import {evaluateNode} from "../interpreter.js";
import {registerBuiltinIdentities} from "../intrinsics.js";
import {reflectionMethods} from "../reflection-frame.js";
import {createSandboxClosure, isSandboxClosure, type SandboxClosure, type SandboxObject} from "../values.js";

// The built-in uses the same async function and for-await frames as guest code.
// Captured intrinsics keep its operations independent of mutable global bindings.
const {node, source} = createDynamicSource("async", "items, mapper, thisArg", `
  "use strict";
  if (mapper !== undefined && typeof mapper !== "function") throw new TypeError("Array.fromAsync mapper must be callable.");
  let method = items[asyncIterator];
  const async = method !== undefined && method !== null;
  if (!async) method = items[syncIterator];
  if (method !== undefined && method !== null) {
    if (typeof method !== "function") throw new TypeError("Iterator method must be callable.");
    const iterator = call(method, items, []);
    if (iterator === null || typeof iterator !== "object" && typeof iterator !== "function") throw new TypeError("Iterator must be an object.");
    const next = iterator.next;
    items = undefined;
    arguments[0] = undefined;
    method = undefined;
    const result = isConstructor(this) ? new this() : [];
    let index = 0;
    const record = {
      next() { return call(next, iterator, []); },
      get return() {
        const close = iterator.return;
        if (close === undefined || close === null) return undefined;
        if (typeof close !== "function") throw new TypeError("Iterator return must be callable.");
        return function(...args) { return call(close, iterator, args); };
      }
    };
    const iterable = async ? {[asyncIterator]() { return record; }}
      : {[asyncIterator]: undefined, [syncIterator]() { return record; }};
    for await (const value of iterable) {
      define(result, index, {__proto__: null, value: mapper === undefined ? value : await call(mapper, thisArg, [value, index]),
        writable: true, enumerable: true, configurable: true});
      index++;
      if (index >= 9007199254740991) throw new TypeError("Array.fromAsync input is too long.");
    }
    result.length = index;
    return result;
  }
  const arrayLike = object(items);
  const size = +arrayLike.length;
  const length = size > 0 ? size < 9007199254740991 ? size - size % 1 : 9007199254740991 : 0;
  const result = isConstructor(this) ? new this(length) : new array(length);
  for (let index = 0; index < length; index++) {
    const value = await arrayLike[index];
    define(result, index, {__proto__: null, value: mapper === undefined ? value : await call(mapper, thisArg, [value, index]),
      writable: true, enumerable: true, configurable: true});
  }
  result.length = length;
  return result;
`);
builtinSources.set("Array.fromAsync/1", source);
builtinSourceNames.set(source, "Array.fromAsync/1");

export function createArrayFromAsync(realmBudget: Budget, intrinsics: SandboxObject): SandboxClosure {
  const isConstructor = createSandboxClosure({sandbox: true, name: "", length: 1,
    call: ([value]) => isSandboxClosure(value) && value.construct !== undefined});
  registerBuiltinIdentities(realmBudget, {"%ArrayFromAsyncIsConstructor%": isConstructor});
  const closure = createSandboxClosure({guest: true, sandbox: true, name: "fromAsync", length: 1,
    retainedValues: () => Object.values(intrinsics),
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      let implementation = (frame?.state as SandboxObject | undefined)?.implementation as SandboxClosure | undefined;
      if (implementation === undefined) {
        const realm = getFunctionRealm(closure);
        const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
        if (owner === undefined) throw new TypeError("Array.fromAsync requires an execution realm.");
        const scope = owner.scope.globalScope().child({
          ...intrinsics,
          asyncIterator: Symbol.asyncIterator, syncIterator: Symbol.iterator, isConstructor
        });
        implementation = createInterpretedClosure(node, {...inheritExecution(owner, context?.execution),
          scope, budget, strict: true, sourceReference: context?.sourceReference, inferredName: "fromAsync"}, evaluateNode);
        if (frame !== undefined) frame.state = {implementation};
      }
      return invokeBuiltinClosure(implementation, args, budget, context, context?.thisValue);
    }});
  reflectionMethods.set(closure, "Array.fromAsync");
  return closure;
}
