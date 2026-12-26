import {AsyncLocalStorage} from "#safe-js-platform";
import type {SandboxObject, SandboxPromise} from "./values.js";

// Identity of the evaluation whose completion waits for dynamically started imports.
export const importGroupContext = new AsyncLocalStorage<SandboxObject | undefined>();
export const promiseImportGroups = new WeakMap<SandboxPromise, SandboxObject>();
