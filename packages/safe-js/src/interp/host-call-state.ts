import type {DynamicCompilationProgress} from "../parse/dynamic-compilation.js";
import type {SandboxClosure, SandboxObject, SandboxPromise, SandboxValue} from "./values.js";

export const hostCapabilityIdentities = new WeakMap<SandboxClosure, string>();
export type HostCallInvocation = {
  id: string;
  output?: import("./host-input-state.js").HostInputProgress;
  capability: SandboxClosure;
  args: readonly SandboxValue[];
  promiseProperties?: Array<[SandboxPromise, SandboxObject]>;
  retainedFrom?: number;
  retainedRecovery?: true;
  nested?: Array<{source: string} & ({execution?: SandboxPromise; compilation?: DynamicCompilationProgress; queued?: true} | {status: "rejected"; value: SandboxValue})>;
  callbacks: Array<(({status: "fulfilled" | "rejected"; value: SandboxValue} | {pending: SandboxPromise}) & {callbackIds?: number[]}) | undefined>;
};
export const hostCallInvocations = new WeakMap<SandboxPromise, HostCallInvocation>();
