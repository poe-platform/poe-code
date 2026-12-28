import type { SandboxClosure, SandboxValue } from "./values.js";
import type { ReflectionFrame } from "./reflection-frame.js";

export type DisposableResource = {
  method: SandboxClosure;
  receiver: SandboxValue;
  args: SandboxValue[];
};

export type DisposableStackState = {
  disposed: boolean;
  active: boolean;
  activeFrame?: ReflectionFrame;
  resources: DisposableResource[];
};

export const disposableStackStates = new WeakMap<object, DisposableStackState>();
