import type {SandboxClosure, SandboxPromise, SandboxValue} from "./values.js";

export const hostCapabilityIdentities = new WeakMap<SandboxClosure, string>();
export type HostCallInvocation = {
  id: string;
  capability: SandboxClosure;
  args: readonly SandboxValue[];
  nested?: Array<{source: string} & ({execution?: SandboxPromise; queued?: true} | {status: "rejected"; value: SandboxValue})>;
  callbacks: Array<(({status: "fulfilled" | "rejected"; value: SandboxValue} | {pending: SandboxPromise}) & {callbackIds?: number[]}) | undefined>;
};
export const hostCallInvocations = new WeakMap<SandboxPromise, HostCallInvocation>();
