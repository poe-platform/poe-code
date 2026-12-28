import type {SandboxValue, SandboxObject} from "./values.js";
import type {PrimitiveConversionState} from "./string-coercion.js";

// Internal-method locals must outlive a guest callback, including nested Proxy traps.
export type PropertyOperationState = {
  phase: string;
  writeVisited?: true;
  lookup?: {value?: SandboxValue; depth?: number};
  proxy?: {target: SandboxValue; handler: SandboxValue; trap?: SandboxValue; ready?: boolean};
  child?: PropertyOperationState;
  result?: SandboxValue;
  descriptor?: SandboxObject;
  fields?: SandboxObject;
  keys?: Array<string | symbol>;
  targetKeys?: Array<string | symbol>;
  protectedKeys?: Array<string | symbol>;
  index?: number;
  length?: number;
  extensible?: boolean;
  conversion?: PrimitiveConversionState;
};
