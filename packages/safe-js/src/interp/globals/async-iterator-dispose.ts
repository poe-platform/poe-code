import {createDynamicSource} from "../../parse/dynamic-source.js";
import {builtinSources, builtinSourceNames} from "../../parse/function-source.js";
import {createInterpretedClosure} from "../async.js";
import type {Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {getFunctionRealm, inheritExecution, intrinsicRealmContexts} from "../function-realm.js";
import {evaluateNode} from "../interpreter.js";
import {registerBuiltinIdentities} from "../intrinsics.js";
import {registerIntrinsicFunction} from "../object-model.js";
import {reflectionMethods} from "../reflection-frame.js";
import {wellKnownSymbols} from "../symbols.js";
import {createSandboxClosure, type SandboxClosure, type SandboxObject} from "../values.js";

const {node, source} = createDynamicSource("async", "", `
  "use strict";
  const method = this.return;
  if (method === undefined || method === null) return;
  if (typeof method !== "function") throw new TypeError("Iterator return must be callable.");
  await call(method, this, []);
`);
builtinSources.set("AsyncIterator.asyncDispose/1", source);
builtinSourceNames.set(source, "AsyncIterator.asyncDispose/1");

export function installAsyncIteratorDispose(prototype: SandboxObject, realmBudget: Budget, intrinsics: SandboxObject): void {
  // Existing pending disposal snapshots retain this promise-reaction identity.
  const unwrap = createSandboxClosure({guest: true, sandbox: true, name: "", length: 1, call: () => undefined});
  registerBuiltinIdentities(realmBudget, {"%AsyncIteratorDisposeResult%": unwrap});
  registerIntrinsicFunction(realmBudget, unwrap);
  const dispose = createSandboxClosure({
    guest: true, sandbox: true, name: "[Symbol.asyncDispose]", length: 0,
    retainedValues: () => Object.values(intrinsics),
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      let implementation = (frame?.state as SandboxObject | undefined)?.implementation as SandboxClosure | undefined;
      if (implementation === undefined) {
        const realm = getFunctionRealm(dispose);
        const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
        if (owner === undefined) throw new TypeError("Async iterator disposal requires an execution realm.");
        implementation = createInterpretedClosure(node, {...inheritExecution(owner, context?.execution),
          scope: owner.scope.globalScope().child(intrinsics), budget, strict: true,
          sourceReference: context?.sourceReference, inferredName: "[Symbol.asyncDispose]"}, evaluateNode);
        if (frame !== undefined) frame.state = {implementation};
      }
      return invokeBuiltinClosure(implementation, args, budget, context, context?.thisValue);
    }
  });
  reflectionMethods.set(dispose, "AsyncIterator.asyncDispose");
  Object.defineProperty(prototype, wellKnownSymbols.asyncDispose, {value: dispose, writable: true, configurable: true});
  registerIntrinsicFunction(realmBudget, dispose);
}
