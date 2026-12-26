import {interpret, type InterpretOptions, type Scope} from "./interp/interpreter.js";
import {isSandboxClosure, type SandboxValue} from "./interp/values.js";
import {createEntryPointArgName, createEntryPointAwait} from "./parse/execution-root.js";
import type {SourceSpan} from "./parse/parser.js";

export function callEntryPoint({args, filename, span, scope, ...options}: InterpretOptions & {
  args: readonly SandboxValue[];
  filename: string;
  span: SourceSpan;
  scope: Scope;
}) {
  const defaultExport = scope.lookup("default");
  if (!defaultExport.found)
    throw new Error(`Script ${filename} does not export a default function.`);
  if (!isSandboxClosure(defaultExport.value))
    throw new TypeError(`Default export in ${filename} must be callable.`);
  const entryScope = scope.child({
    __agentScriptEntryPoint: defaultExport.value,
    ...Object.fromEntries(args.map((value, index) => [createEntryPointArgName(index), value]))
  });
  return interpret(createEntryPointAwait(args.length, span), {
    ...options,
    entryPointArgs: args.length,
    scope: entryScope,
    surfaceUnhandledThrows: true,
    useScopeDirectly: true
  });
}
