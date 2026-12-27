import {TailCallHandoff} from "./tail-call.js";
import { createSandboxClosure, registerClosureCaptureCollector, type SandboxClosure } from "./values.js";
import { boundFunctionStates, type BoundFunctionState } from "./bound-function-state.js";
import type { FunctionMethodOptions } from "./methods/function.js";

export function createBoundFunction(
  state: BoundFunctionState,
  name: string | undefined,
  length: number | undefined,
  callClosure: FunctionMethodOptions["callClosure"]
): SandboxClosure {
  const retainedValues = () => [state.target, state.thisValue, ...state.args, bound.name];
  const bound = createSandboxClosure({
    guest: true,
    sandbox: true,
    name,
    length,
    boundTarget: state.target,
    retainedValues,
    call: (args) => {
      const values = [...state.args, ...args];
      return new TailCallHandoff(state.target, state.thisValue, values);
    },
    ...(state.target.construct === undefined ? {} : {
      construct: (args, context) => {
        const values = [...state.args, ...args];
        const newTarget = context?.newTarget === bound ? state.target : context?.newTarget;
        return context?.invokeClosure === undefined
          ? callClosure(state.target, values, context?.stack ?? [], undefined, true, newTarget, context)
          : context.invokeClosure(state.target, values, undefined, true, newTarget);
      }
    })
  });
  // Preserve source argument iteration, but keep the collected root snapshot
  // inside the measurement instead of exposing a new native result array.
  registerClosureCaptureCollector(bound, retainedValues, append => {
    append(state.target);
    append(state.thisValue);
    for (const value of state.args) append(value);
    append(bound.name);
  });
  boundFunctionStates.set(bound, state);
  return bound;
}
