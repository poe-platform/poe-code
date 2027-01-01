import { directoryStackEntries } from "./directory-stack.js";
import { bytesToHex, encodeBytes } from "../byte-encoding.js";
import { VariableAttributes } from "./variable-attributes.js";
import { numericIndex, type ArrayIndex } from "./arrays/syntax.js";
import { shellValueByteLength, shellValueBytes, shellValueFromBytes, shellValueRetainedBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { resolvePath } from "../contracts/index.js";
import { ArrayOwner } from "./arrays/ledger.js";
import { IndexedBinding, OwnedText, valueToken } from "./arrays/bindings.js";
import { arrayStore, requireArrays, stateMonitor, trackState } from "./arrays/state.js";
import type { InvocationScope } from "./cleanup.js";
import { functionDisplay } from "./display.js";
import { cloneGetoptsState } from "./getopts.js";
import { cloneScalarVariables } from "./scalar-variables.js";
import { parseShell, type Command, type CapturedShellSyntax } from "./parser.js";
import { sharedAliases, sharedCommandHashes, sharedVariableAttributes, writableFunctions, type Budget, type State } from "./runtime.js";
import type {
  ShellSessionArraySnapshot,
  ShellSessionOptionsSnapshot,
  ShellSessionState,
  ShellSessionValue,
} from "./types.js";

const cachedArraySnapshots = new WeakMap<IndexedBinding, { snapshot: ShellSessionArraySnapshot; version: number; assigned: boolean }>();
const capturedArraySnapshots = new WeakMap<ShellSessionArraySnapshot, ArrayIndex>();
const capturedArrayKeyIndices = new WeakMap<ShellSessionArraySnapshot, ReadonlyMap<string, number>>();

// Only our immutable snapshots can be reused without revalidating their contents.
// Finite budgets use the eager restore path, including its per-element admissions.
function deferArrayRestore(binding: IndexedBinding, snapshot: ShellSessionArraySnapshot, signal: AbortSignal): void {
  const readValues = new Map<ArrayIndex, OwnedText>();
  const restoreToken = (value: ShellSessionValue): OwnedText => {
    const restored = typeof value === "string" ? value : shellValueFromBytes(Uint8Array.from(value));
    const bytes = shellValueByteLength(restored);
    return new OwnedText(restored, bytes, binding.owner.reserve({
      payload: bytes,
      metadata: 32 + (typeof restored === "string" ? 0 : shellValueRetainedBytes(restored) - bytes),
      work: bytes + 4,
    }));
  };
  const materialize = (): void => {
    signal.throwIfAborted();
    binding.owner.assertOpen();
    Reflect.deleteProperty(binding, "getValue");
    Reflect.deleteProperty(binding, "findKey");
    const assigned = binding.assigned;
    Object.defineProperties(binding, {
      values: { value: new Map(), writable: true, configurable: true, enumerable: true },
      keys: { value: new Map(), writable: true, configurable: true, enumerable: true },
      keyByIndex: { value: new Map(), writable: true, configurable: true, enumerable: true },
      maximum: { value: -1, writable: true, configurable: true, enumerable: true },
    });
    for (const key of snapshot.keyOrder ?? Object.keys(snapshot.elements)) {
      signal.throwIfAborted();
      const value = snapshot.elements[key];
      if (value === undefined) continue;
      const keyValue = snapshot.keyEncoding === "hex" ? shellValueFromBytes(encodeBytes(key, "hex")) : key;
      const index = binding.associative
        ? binding.resolveOrInsertKeySync(snapshot.keyEncoding === "hex" ? key : bytesToHex(shellValueBytes(keyValue)), keyValue, shellValueByteLength(keyValue))
        : numericIndex({ source: key, decimal: key });
      if (index === undefined || index < 0) continue;
      const token = value === null ? undefined : readValues.get(index) ?? restoreToken(value);
      try { binding.insert(index, token); }
      catch (error) { token?.release(); throw error; }
    }
    binding.assigned = assigned;
  };
  // Captured associative snapshots use hex identities and keyOrder offsets.
  // Build their lookup once during capture, not on each restored turn.
  if (binding.associative) {
    Object.defineProperty(binding, "findKey", {
      configurable: true,
      value(identity: string): ArrayIndex | undefined {
        signal.throwIfAborted();
        binding.owner.assertOpen();
        return capturedArrayKeyIndices.get(snapshot)!.get(identity);
      },
    });
  }
  // The snapshot owns immutable values, independently of the closed turn that
  // captured them. Read only the requested cell until mutable storage is needed.
  binding.maximum = capturedArraySnapshots.get(snapshot)!;
  Object.defineProperty(binding, "getValue", {
    configurable: true,
    value(index: ArrayIndex): ShellValue | undefined {
      signal.throwIfAborted();
      binding.owner.assertOpen();
      const key = binding.associative ? snapshot.keyOrder![Number(index)] : String(index);
      const value = key === undefined ? undefined : snapshot.elements[key];
      if (value === undefined || value === null) return undefined;
      let token = readValues.get(index);
      if (!token) {
        binding.owner.reserve({ slots: 1, metadata: 32, work: 5 });
        token = restoreToken(value);
        readValues.set(index, token);
      }
      return token.shellValue;
    },
  });
  for (const field of ["values", "keys", "keyByIndex"] as const) {
    Object.defineProperty(binding, field, {
      configurable: true,
      enumerable: true,
      get() { materialize(); return binding[field]; },
    });
  }
}

const cachedCommandHashSnapshots = new WeakMap<ShellSessionState, {
  commands: NonNullable<State["hashedCommands"]>;
  get: PropertyDescriptor["get"];
}>();
// Captured tables are copy-on-write, so their measured size stays valid.
const cachedCommandHashBytes = new WeakMap<NonNullable<State["hashedCommands"]>, number>();
const cachedAliasSnapshots = new WeakMap<ShellSessionState, {
  aliases: NonNullable<State["aliases"]>;
  get: PropertyDescriptor["get"];
}>();
const cachedAliasBytes = new WeakMap<NonNullable<State["aliases"]>, number>();
interface CachedFunctionAst {
  body: Command;
  sourceText: string;
  // Live captured bodies are already admitted; restored text is parser-specific.
  syntax?: CapturedShellSyntax | undefined;
  maxParseUnits?: number;
  maxSyntaxDepth?: number;
}
const cachedFunctionAsts = new WeakMap<ShellSessionState, ReadonlyMap<string, CachedFunctionAst>>();
const cachedAttributeSnapshots = new WeakMap<ShellSessionState, {
  attributes: VariableAttributes;
  get: PropertyDescriptor["get"];
}>();
const cachedScalarSnapshots = new WeakMap<ShellSessionState, {
  variables: Record<string, string>;
  get: PropertyDescriptor["get"];
}>();
const cachedPositionalSnapshots = new WeakMap<ShellSessionState, {
  values: string[];
  get: PropertyDescriptor["get"];
}>();
// Only private frozen lists carry a reusable byte total.
const cachedPositionalBytes = new WeakMap<string[], number>();
// Bodies are replaced on redefinition; weak keys release text with its AST.
const cachedFunctionTexts = new WeakMap<Command, Map<string, string>>();

function captureValue(value: ShellValue): ShellSessionValue {
  return typeof value === "string" ? value : Array.from(shellValueBytes(value));
}

function restoreValue(value: ShellSessionValue, budget: Budget): ShellValue {
  if (typeof value === "string") return value;
  budget.signal.throwIfAborted();
  if (value.length > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
  return shellValueFromBytes(Uint8Array.from(value));
}

export function captureShellSessionState(state: State, exitCode: number): ShellSessionState {
  const monitor = stateMonitor(state);
  const store = arrayStore(state);
  const arrayNames = new Set<string>(store ? store.bindings.keys() : []);
  // Strings can share the existing copy-on-write store. Byte values still
  // need an owned serialization before this invocation's value arena closes.
  let sharedVariables = monitor?.values.hasObjectValues() ? undefined
    : cloneScalarVariables(monitor?.raw.variables ?? state.variables);
  let variables: Record<string, ShellSessionValue> | undefined;
  if (sharedVariables) {
    for (const name of arrayNames) delete sharedVariables[name];
  } else {
    variables = {};
    for (const [key, value] of Object.entries(state.variables)) {
      if (arrayNames.has(key)) continue;
      variables[key] = captureValue(monitor?.values.get(key, value) ?? value);
    }
  }

  const arrays: Record<string, ShellSessionArraySnapshot> = {};
  if (store) {
    for (const [name, { binding }] of store.bindings.entries()) {
      const cached = cachedArraySnapshots.get(binding);
      if (cached && cached.version === binding.version && cached.assigned === binding.assigned) {
        arrays[name] = cached.snapshot;
        continue;
      }
      const elements: Record<string, ShellSessionValue | null> = {};
      const keyOrder: string[] = [];
      const keyIndices = binding.associative ? new Map<string, number>() : undefined;
      if (binding.associative) {
        for (const [key, entry] of binding.keys) {
          const val = binding.values.get(entry.index);
          if (val !== undefined) {
            elements[key] = val.text === undefined ? null : captureValue(val.text.shellValue);
            keyIndices!.set(key, keyOrder.length);
            keyOrder.push(key);
          }
        }
      } else {
        for (const [idx, val] of binding.values.entries()) {
          elements[String(idx)] = val.text === undefined ? null : captureValue(val.text.shellValue);
        }
      }
      for (const value of Object.values(elements)) if (Array.isArray(value)) Object.freeze(value);
      const snapshot: ShellSessionArraySnapshot = Object.freeze({
        kind: binding.associative ? "associative" : "indexed",
        elements: Object.freeze(elements),
        ...(binding.associative ? { keyEncoding: "hex" as const, keyOrder: Object.freeze(keyOrder) } : {}),
        assigned: binding.assigned,
      });
      capturedArraySnapshots.set(snapshot, binding.associative ? keyOrder.length - 1 : binding.maximum);
      if (keyIndices) capturedArrayKeyIndices.set(snapshot, keyIndices);
      cachedArraySnapshots.set(binding, { snapshot, version: binding.version, assigned: binding.assigned });
      arrays[name] = snapshot;
    }
  }

  const functions: Record<string, string> = {};
  const functionSources: Record<string, NonNullable<ShellSessionState["functionSources"]>[string]> = {};
  const astMap = new Map<string, CachedFunctionAst>();
  for (const [name, body] of state.functions.entries()) {
    let texts = cachedFunctionTexts.get(body);
    if (!texts) cachedFunctionTexts.set(body, texts = new Map());
    let text = texts.get(name);
    if (text === undefined) {
      text = `function ${functionDisplay(name, body)}`;
      texts.set(name, text);
    }
    functions[name] = text;
    functionSources[name] = { sourceName: body.sourceName, sourceFile: body.sourceFile, byteLocale: body.byteLocale };
    astMap.set(name, { body, sourceText: text });
  }

  let sharedAttributes = (monitor?.raw ?? state).variableAttributes;
  if (sharedAttributes) {
    // Empty declarations were never included in session snapshots.
    if (sharedAttributes.activeCount !== sharedAttributes.size) {
      const active = new VariableAttributes();
      for (const [name, attrs] of sharedAttributes) if (attrs) active.set(name, attrs);
      sharedAttributes = active;
    }
    sharedVariableAttributes.add(sharedAttributes);
  }
  let variableAttributes: ShellSessionState["variableAttributes"] = sharedAttributes ? undefined : {};

  const options: ShellSessionOptionsSnapshot = {
    cdable_vars: Boolean(state.cdable_vars),
    checkhash: Boolean(state.checkhash),
    shift_verbose: Boolean(state.shift_verbose),
    dotglob: Boolean(state.dotglob),
    globskipdots: state.globskipdots !== false,
    sourcepath: state.sourcepath !== false,
    globstar: Boolean(state.globstar),
    nullglob: Boolean(state.nullglob),
    failglob: Boolean(state.failglob),
    lastpipe: Boolean(state.lastpipe),
    inherit_errexit: Boolean(state.inherit_errexit),
    localvar_inherit: Boolean(state.localvar_inherit),
    localvar_unset: Boolean(state.localvar_unset),
    expand_aliases: Boolean(state.expand_aliases),
    nocaseglob: Boolean(state.nocaseglob),
    nocasematch: Boolean(state.nocasematch),
    patsub_replacement: state.patsub_replacement !== false,
    xpg_echo: Boolean(state.xpg_echo),
    varredir_close: Boolean(state.varredir_close),
    extglob: Boolean((state as { extglob?: boolean }).extglob),
    extdebug: state.extensions?.shoptOptions.get("extdebug")?.enabled ?? false,
    braceexpand: state.braceexpand !== false,
    hashall: state.hashall !== false,
    noglob: Boolean(state.noglob),
    noclobber: Boolean(state.noclobber),
    allexport: Boolean(state.allexport),
    noexec: Boolean(state.noexec),
    physical: Boolean(state.physical),
    pipefail: Boolean(state.pipefail),
    errexit: Boolean(state.errexit),
    errtrace: Boolean(state.extensions?.options.get("errtrace")?.enabled),
    functrace: Boolean(state.extensions?.options.get("functrace")?.enabled),
    nounset: Boolean(state.nounset),
    emacs: Boolean(state.emacs),
    histexpand: Boolean(state.histexpand),
    history: Boolean(state.history),
    ignoreeof: Boolean(state.ignoreeof),
    "interactive-comments": Boolean(state["interactive-comments"]),
    keyword: Boolean(state.keyword),
    monitor: Boolean(state.monitor),
    nolog: Boolean(state.nolog),
    notify: Boolean(state.notify),
    onecmd: Boolean(state.onecmd),
    posix: Boolean(state.posix),
    privileged: Boolean(state.privileged),
    verbose: Boolean(state.verbose),
    vi: Boolean(state.vi),
  };

  let sharedCommands = (monitor?.raw ?? state).hashedCommands;
  if (sharedCommands) sharedCommandHashes.add(sharedCommands);
  let hashedCommands: ShellSessionState["hashedCommands"] = sharedCommands ? undefined : {};
  let sharedAliasTable = (monitor?.raw ?? state).aliases;
  if (sharedAliasTable) sharedAliases.add(sharedAliasTable);
  let aliases: ShellSessionState["aliases"] = sharedAliasTable ? undefined : {};
  const rawPositionals = (monitor?.raw ?? state).positional;
  const positionalOffset = state.positionalOffset ?? 0;
  let sharedPositionals: string[] | undefined;
  let positionalParams: ShellSessionState["positionalParams"];
  if (!monitor?.positionals.hasObjectValues()) {
    if (positionalOffset === 0 && cachedPositionalBytes.has(rawPositionals)) {
      sharedPositionals = rawPositionals;
    } else {
      sharedPositionals = rawPositionals.slice(positionalOffset);
      let bytes = 0;
      for (const value of sharedPositionals) bytes += shellValueByteLength(value);
      Object.freeze(sharedPositionals);
      cachedPositionalBytes.set(sharedPositionals, bytes);
    }
  } else {
    positionalParams = rawPositionals.slice(positionalOffset).map((value, index) => captureValue(monitor.positionals.get(String(index + positionalOffset), value)));
  }
  const snapshot: ShellSessionState = {
    get hashedCommands() {
      // Public reads own editable records; internal turns retain the Map.
      if (sharedCommands) {
        hashedCommands = Object.fromEntries([...sharedCommands].map(([name, entry]) => [name, { ...entry }]));
        sharedCommands = undefined;
        cachedCommandHashSnapshots.delete(snapshot);
      }
      return hashedCommands;
    },
    set hashedCommands(value: ShellSessionState["hashedCommands"]) {
      hashedCommands = value;
      sharedCommands = undefined;
      cachedCommandHashSnapshots.delete(snapshot);
    },
    ...(state.getopts ? { getopts: cloneGetoptsState(state.getopts.cursor) } : {}),
    disabledBuiltins: [...state.disabledBuiltins ?? []],
    get aliases() {
      // Public reads own editable records; internal turns retain the Map.
      if (sharedAliasTable) {
        aliases = Object.fromEntries(sharedAliasTable);
        sharedAliasTable = undefined;
        cachedAliasSnapshots.delete(snapshot);
      }
      return aliases;
    },
    set aliases(value: ShellSessionState["aliases"]) {
      aliases = value;
      sharedAliasTable = undefined;
      cachedAliasSnapshots.delete(snapshot);
    },
    get positionalParams() {
      // Public reads expose an editable copy; internal turns keep the list.
      if (sharedPositionals) {
        positionalParams = sharedPositionals.slice();
        sharedPositionals = undefined;
        cachedPositionalSnapshots.delete(snapshot);
      }
      return positionalParams;
    },
    set positionalParams(value: ShellSessionState["positionalParams"]) {
      positionalParams = value;
      sharedPositionals = undefined;
      cachedPositionalSnapshots.delete(snapshot);
    },
    arg0: state.arg0,
    bashArgv0Disabled: state.bashArgv0Disabled,
    dirstackDisabled: state.dirstackDisabled,
    globIgnoreActive: Boolean(state.globIgnoreActive),
    randomSeed: state.randomSeed,
    randomDisabled: state.randomDisabled,
    secondsOrigin: state.secondsOrigin,
    secondsDisabled: state.secondsDisabled,
    epochSecondsDisabled: state.epochSecondsDisabled,
    epochRealtimeDisabled: state.epochRealtimeDisabled,
    srandomDisabled: state.srandomDisabled,
    cwd: state.logicalCwd ?? state.cwd,
    ...(state.logicalCwd === undefined || state.logicalCwd === state.cwd ? {} : { physicalCwd: state.cwd }),
    umask: state.umask ?? 0o022,
    variablesComplete: true,
    get variables() {
      // Public reads expose the same editable plain dictionary as before.
      // Once exposed, restore must honor edits rather than the private store.
      if (sharedVariables) {
        variables = { ...sharedVariables };
        sharedVariables = undefined;
        cachedScalarSnapshots.delete(snapshot);
      }
      return variables;
    },
    set variables(value: Record<string, ShellSessionValue> | undefined) {
      variables = value;
      sharedVariables = undefined;
      cachedScalarSnapshots.delete(snapshot);
    },
    exported: [...state.exported],
    readonlyVariables: state.readonlyVariables ? [...state.readonlyVariables] : [],
    get variableAttributes() {
      // Public reads own editable records; live turns retain the immutable Map.
      if (sharedAttributes) {
        variableAttributes = Object.fromEntries(sharedAttributes);
        sharedAttributes = undefined;
        cachedAttributeSnapshots.delete(snapshot);
      }
      return variableAttributes;
    },
    set variableAttributes(value: ShellSessionState["variableAttributes"]) {
      variableAttributes = value;
      sharedAttributes = undefined;
      cachedAttributeSnapshots.delete(snapshot);
    },
    arrays,
    functions,
    functionSources,
    exportedFunctions: state.exportedFunctions ? [...state.exportedFunctions] : [],
    readonlyFunctions: state.readonlyFunctions ? [...state.readonlyFunctions] : [],
    tracedFunctions: state.tracedFunctions ? [...state.tracedFunctions] : [],
    directoryStack: state.directoryStack ? [...directoryStackEntries(state.directoryStack)] : [],
    options,
    status: exitCode,
  };
  if (sharedCommands) cachedCommandHashSnapshots.set(snapshot, {
    commands: sharedCommands,
    get: Object.getOwnPropertyDescriptor(snapshot, "hashedCommands")!.get,
  });
  if (sharedAliasTable) cachedAliasSnapshots.set(snapshot, {
    aliases: sharedAliasTable,
    get: Object.getOwnPropertyDescriptor(snapshot, "aliases")!.get,
  });
  if (sharedPositionals) cachedPositionalSnapshots.set(snapshot, {
    values: sharedPositionals,
    get: Object.getOwnPropertyDescriptor(snapshot, "positionalParams")!.get,
  });
  if (sharedAttributes) cachedAttributeSnapshots.set(snapshot, {
    attributes: sharedAttributes,
    get: Object.getOwnPropertyDescriptor(snapshot, "variableAttributes")!.get,
  });
  cachedFunctionAsts.set(snapshot, astMap);
  if (sharedVariables) cachedScalarSnapshots.set(snapshot, {
    variables: sharedVariables,
    get: Object.getOwnPropertyDescriptor(snapshot, "variables")!.get,
  });
  return snapshot;
}

export async function restoreShellSessionState(
  state: State,
  snapshot: ShellSessionState,
  explicitOptions: { readonly cwd?: string | undefined; readonly env?: Readonly<Record<string, string>> | undefined },
  budget: Budget,
  scope: InvocationScope,
  syntax?: CapturedShellSyntax,
): Promise<State> {
  const resolvedCwd = explicitOptions.cwd !== undefined
    ? resolvePath("/", explicitOptions.cwd)
    : resolvePath("/", snapshot.cwd || "/");
  state.cwd = explicitOptions.cwd === undefined && snapshot.physicalCwd !== undefined
    ? resolvePath("/", snapshot.physicalCwd) : resolvedCwd;
  state.logicalCwd = resolvedCwd;
  if (snapshot.arg0 !== undefined) state.arg0 = snapshot.arg0;
  if (snapshot.dirstackDisabled !== undefined) state.dirstackDisabled = snapshot.dirstackDisabled;
  if (snapshot.bashArgv0Disabled !== undefined) state.bashArgv0Disabled = snapshot.bashArgv0Disabled;
  if (snapshot.epochSecondsDisabled !== undefined) state.epochSecondsDisabled = snapshot.epochSecondsDisabled;
  if (snapshot.epochRealtimeDisabled !== undefined) state.epochRealtimeDisabled = snapshot.epochRealtimeDisabled;
  if (snapshot.srandomDisabled !== undefined) state.srandomDisabled = snapshot.srandomDisabled;
  if (snapshot.randomSeed !== undefined) state.randomSeed = snapshot.randomSeed;
  if (snapshot.randomDisabled !== undefined) state.randomDisabled = snapshot.randomDisabled;
  if (snapshot.getopts) {
    state.getopts = { cursor: cloneGetoptsState(snapshot.getopts) };
  }
  if (snapshot.secondsOrigin !== undefined) state.secondsOrigin = snapshot.secondsOrigin;
  if (snapshot.secondsDisabled !== undefined) state.secondsDisabled = snapshot.secondsDisabled;
  const cachedPositionals = cachedPositionalSnapshots.get(snapshot);
  if (cachedPositionals && Object.getOwnPropertyDescriptor(snapshot, "positionalParams")?.get === cachedPositionals.get) {
    budget.signal.throwIfAborted();
    if (cachedPositionalBytes.get(cachedPositionals.values)! > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
    state.positional = cachedPositionals.values;
  } else if (snapshot.positionalParams) {
    let bytes = 0;
    for (const value of snapshot.positionalParams) {
      budget.signal.throwIfAborted();
      bytes += typeof value === "string" ? shellValueByteLength(value) : value.length;
      if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
    }
    if (snapshot.positionalParams.every(value => typeof value === "string")) {
      state.positional = [...snapshot.positionalParams];
    } else {
      state = trackState(state, budget, scope);
      const values = snapshot.positionalParams.map(value => restoreValue(value, budget));
      stateMonitor(state)!.positionals.replace(
        values.map((value, index) => [String(index), value] as const),
        () => { state.positional = values.map(shellValueText); },
      );
    }
  }
  const cachedAliases = cachedAliasSnapshots.get(snapshot);
  if (cachedAliases && Object.getOwnPropertyDescriptor(snapshot, "aliases")?.get === cachedAliases.get) {
    budget.signal.throwIfAborted();
    if (budget.limits.maxExpansionBytes !== Infinity) {
      let bytes = cachedAliasBytes.get(cachedAliases.aliases);
      if (bytes === undefined) {
        bytes = 0;
        for (const [name, value] of cachedAliases.aliases) {
          budget.signal.throwIfAborted();
          bytes += shellValueByteLength(name) + shellValueByteLength(value);
          if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
        }
        cachedAliasBytes.set(cachedAliases.aliases, bytes);
      }
      if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
    }
    state.aliases = cachedAliases.aliases;
  } else if (snapshot.aliases) {
    let bytes = 0;
    const aliases = new Map<string, string>();
    for (const [name, value] of Object.entries(snapshot.aliases)) {
      budget.signal.throwIfAborted();
      bytes += shellValueByteLength(name) + shellValueByteLength(value);
      if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
      aliases.set(name, value);
    }
    state.aliases = aliases;
    // Keep the measured table immutable if this invocation edits an alias.
    sharedAliases.add(aliases);
    cachedAliasBytes.set(aliases, bytes);
  }
  if (snapshot.disabledBuiltins) {
    let bytes = 0;
    const disabled = new Set<string>();
    for (const name of snapshot.disabledBuiltins) {
      budget.signal.throwIfAborted();
      bytes += shellValueByteLength(name);
      if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
      disabled.add(name);
    }
    state.disabledBuiltins = disabled;
  }
  if (typeof snapshot.umask === "number") {
    state.umask = snapshot.umask & 0o777;
  }
  if (typeof snapshot.status === "number") {
    state.status = snapshot.status;
  }

  const cachedScalars = cachedScalarSnapshots.get(snapshot);
  const reuseScalars = cachedScalars && snapshot.variablesComplete && !stateMonitor(state)
    && Object.getOwnPropertyDescriptor(snapshot, "variables")?.get === cachedScalars.get;
  if (reuseScalars) {
    state.variables = cloneScalarVariables(cachedScalars.variables);
    // The new invocation installs accessors bound to its own options.
    delete state.variables.SHELLOPTS;
    delete state.variables.BASHOPTS;
    state.exported.clear();
  } else if (snapshot.variablesComplete) {
    for (const name of Object.keys(state.variables)) {
      // Byte positionals may have already installed the live option accessors.
      if (name !== "SHELLOPTS" && name !== "BASHOPTS") delete state.variables[name];
    }
    state.exported.clear();
  }
  if (!reuseScalars && snapshot.variables) {
    for (const [name, value] of Object.entries(snapshot.variables)) {
      // These accessors are rebuilt from the restored options, not their text.
      if (name === "SHELLOPTS" || name === "BASHOPTS") continue;
      if (typeof value === "string") state.variables[name] = value;
      else {
        state = trackState(state, budget, scope);
        const restored = restoreValue(value, budget);
        stateMonitor(state)!.values.publish(name, restored, () => {
          state.variables[name] = shellValueText(restored);
          return true;
        });
      }
    }
  }
  if (snapshot.exported) {
    state.exported.clear();
    for (const name of snapshot.exported) {
      state.exported.add(name);
    }
  }
  if (explicitOptions.env) {
    for (const [name, value] of Object.entries(explicitOptions.env)) {
      state.variables[name] = value;
      state.exported.add(name);
    }
  }
  state.variables.PWD = resolvedCwd;

  if (!Object.hasOwn(explicitOptions.env ?? {}, "PATH")) {
    const cached = cachedCommandHashSnapshots.get(snapshot);
    if (cached && Object.getOwnPropertyDescriptor(snapshot, "hashedCommands")?.get === cached.get) {
      budget.signal.throwIfAborted();
      if (budget.limits.maxExpansionBytes !== Infinity) {
        let bytes = cachedCommandHashBytes.get(cached.commands);
        if (bytes === undefined) {
          bytes = 0;
          for (const [name, entry] of cached.commands) {
            budget.signal.throwIfAborted();
            bytes += shellValueByteLength(name) + shellValueByteLength(entry.path);
            if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
          }
          cachedCommandHashBytes.set(cached.commands, bytes);
        }
        if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
      }
      state.hashedCommands = cached.commands;
    } else if (snapshot.hashedCommands) {
      let bytes = 0;
      state.hashedCommands = new Map();
      for (const [name, entry] of Object.entries(snapshot.hashedCommands)) {
        budget.signal.throwIfAborted();
        bytes += shellValueByteLength(name) + shellValueByteLength(entry.path);
        if (bytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
        state.hashedCommands.set(name, { ...entry });
      }
    }
  }

  if (snapshot.readonlyVariables && snapshot.readonlyVariables.length > 0) {
    state.readonlyVariables ??= new Set();
    for (const name of snapshot.readonlyVariables) {
      state.readonlyVariables.add(name);
    }
  }
  const cachedAttributes = cachedAttributeSnapshots.get(snapshot);
  if (cachedAttributes && Object.getOwnPropertyDescriptor(snapshot, "variableAttributes")?.get === cachedAttributes.get) {
    state.variableAttributes = cachedAttributes.attributes;
  } else if (snapshot.variableAttributes) {
    state.variableAttributes ??= new VariableAttributes();
    state.variableAttributes.delete("OPTIND");
    for (const [name, attrs] of Object.entries(snapshot.variableAttributes)) {
      if (attrs) state.variableAttributes.set(name, attrs);
    }
  }

  const cachedAsts = cachedFunctionAsts.get(snapshot);
  const restoredAsts = new Map<string, CachedFunctionAst>();
  if (snapshot.functions) {
    for (const [name, sourceText] of Object.entries(snapshot.functions)) {
      const source = snapshot.functionSources?.[name];
      const cached = cachedAsts?.get(name);
      if (cached && cached.sourceText === sourceText
        && cached.body.sourceName === source?.sourceName
        && cached.body.sourceFile === source?.sourceFile
        && (cached.body.byteLocale ?? false) === (source?.byteLocale ?? false)
        && (cached.maxParseUnits === undefined || (
          cached.syntax === syntax
          && cached.maxParseUnits === budget.limits.maxParseUnits
          && cached.maxSyntaxDepth === budget.limits.maxSyntaxDepth
        ))) {
        writableFunctions(state).set(name, cached.body);
        restoredAsts.set(name, cached);
        continue;
      }
      if (typeof sourceText === "string" && sourceText.trim().length > 0) {
        try {
          const parseOpts = {
            maxParseUnits: budget.limits.maxParseUnits,
            maxSyntaxDepth: budget.limits.maxSyntaxDepth,
          };
          // Preserve parse-time quotes and extglob despite later session changes.
          const parsed = parseShell(sourceText, 0, { ...parseOpts, extglob: true, byteLocale: source?.byteLocale ?? false }, syntax);
          const cmd = parsed.lists[0]?.pipelines[0]?.commands[0];
          if (cmd && cmd.kind === "function") {
            if (source?.sourceName !== undefined) cmd.body.sourceName = source.sourceName;
            if (source?.sourceFile !== undefined) cmd.body.sourceFile = source.sourceFile;
            writableFunctions(state).set(name, cmd.body);
            restoredAsts.set(name, { body: cmd.body, sourceText, syntax, ...parseOpts });
          }
        } catch {
          // Ignore malformed serialized function entries
        }
      }
    }
  }
  // Replace the table so removed or invalid definitions release their old ASTs.
  cachedFunctionAsts.set(snapshot, restoredAsts);
  if (snapshot.exportedFunctions && snapshot.exportedFunctions.length > 0) {
    state.exportedFunctions ??= new Set();
    for (const name of snapshot.exportedFunctions) {
      state.exportedFunctions.add(name);
    }
  }
  if (snapshot.readonlyFunctions && snapshot.readonlyFunctions.length > 0) {
    state.readonlyFunctions ??= new Set();
    for (const name of snapshot.readonlyFunctions) {
      state.readonlyFunctions.add(name);
    }
  }
  if (snapshot.tracedFunctions && snapshot.tracedFunctions.length > 0) {
    state.tracedFunctions ??= new Set();
    for (const name of snapshot.tracedFunctions) {
      if (state.functions.has(name)) state.tracedFunctions.add(name);
    }
  }

  if (snapshot.directoryStack && snapshot.directoryStack.length > 0) {
    const entries = [...snapshot.directoryStack];
    const bytes = entries.reduce((sum, entry) => sum + shellValueByteLength(entry), 0);
    const head = entries.length;
    entries.push("");
    state.directoryStack = { entries, head, bytes };
  }

  if (snapshot.options) {
    const opts = snapshot.options;
    if (opts.cdable_vars !== undefined) state.cdable_vars = opts.cdable_vars;
    if (opts.checkhash !== undefined) state.checkhash = opts.checkhash;
    if (opts.shift_verbose !== undefined) state.shift_verbose = opts.shift_verbose;
    if (opts.dotglob !== undefined) state.dotglob = opts.dotglob;
    if (opts.globskipdots !== undefined) state.globskipdots = opts.globskipdots;
    if (opts.sourcepath !== undefined) state.sourcepath = opts.sourcepath;
    if (opts.globstar !== undefined) state.globstar = opts.globstar;
    if (opts.nullglob !== undefined) state.nullglob = opts.nullglob;
    if (opts.failglob !== undefined) state.failglob = opts.failglob;
    if (opts.lastpipe !== undefined) state.lastpipe = opts.lastpipe;
    if (opts.inherit_errexit !== undefined) state.inherit_errexit = opts.inherit_errexit;
    if (opts.localvar_inherit !== undefined) state.localvar_inherit = opts.localvar_inherit;
    if (opts.localvar_unset !== undefined) state.localvar_unset = opts.localvar_unset;
    if (opts.expand_aliases !== undefined) state.expand_aliases = opts.expand_aliases;
    if (opts.nocaseglob !== undefined) state.nocaseglob = opts.nocaseglob;
    if (opts.nocasematch !== undefined) state.nocasematch = opts.nocasematch;
    if (opts.patsub_replacement !== undefined) state.patsub_replacement = opts.patsub_replacement;
    if (opts.xpg_echo !== undefined) state.xpg_echo = opts.xpg_echo;
    if (opts.varredir_close !== undefined) state.varredir_close = opts.varredir_close;
    if (opts.extglob !== undefined) (state as { extglob?: boolean }).extglob = opts.extglob;
    if (opts.braceexpand !== undefined) state.braceexpand = opts.braceexpand;
    if (opts.hashall !== undefined) state.hashall = opts.hashall;
    if (opts.noglob !== undefined) state.noglob = opts.noglob;
    if (opts.noclobber !== undefined) state.noclobber = opts.noclobber;
    if (opts.allexport !== undefined) state.allexport = opts.allexport;
    if (opts.noexec !== undefined) state.noexec = opts.noexec;
    if (opts.physical !== undefined) state.physical = opts.physical;
    if (opts.pipefail !== undefined) state.pipefail = opts.pipefail;
    if (opts.errexit !== undefined) state.errexit = opts.errexit;
    if (opts.nounset !== undefined) state.nounset = opts.nounset;
    if (opts.emacs !== undefined) state.emacs = opts.emacs;
    if (opts.histexpand !== undefined) state.histexpand = opts.histexpand;
    if (opts.history !== undefined) state.history = opts.history;
    if (opts.ignoreeof !== undefined) state.ignoreeof = opts.ignoreeof;
    if (opts["interactive-comments"] !== undefined) state["interactive-comments"] = opts["interactive-comments"];
    if (opts.keyword !== undefined) state.keyword = opts.keyword;
    if (opts.monitor !== undefined) state.monitor = opts.monitor;
    if (opts.nolog !== undefined) state.nolog = opts.nolog;
    if (opts.notify !== undefined) state.notify = opts.notify;
    if (opts.onecmd !== undefined) state.onecmd = opts.onecmd;
    if (opts.posix !== undefined) state.posix = opts.posix;
    if (opts.privileged !== undefined) state.privileged = opts.privileged;
    if (opts.verbose !== undefined) state.verbose = opts.verbose;
    if (opts.vi !== undefined) state.vi = opts.vi;
  }

  let tracked = state;
  if (snapshot.arrays && Object.keys(snapshot.arrays).length > 0) {
    tracked = trackState(state, budget, scope);
    const store = requireArrays(tracked);
    const operation = ArrayOwner.create(store.owner.ledger, store.owner);
    const holding = store.owner.hold();
    try {
      for (const [name, arr] of Object.entries(snapshot.arrays)) {
        delete tracked.variables[name];
        const isAssoc = arr.kind === "associative";
        const prepared = await store.prepareName(name, operation, budget.signal);
        const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
        const binding = IndexedBinding.create(store.owner, isAssoc);
        binding.assigned = arr.assigned !== false;
        if (capturedArraySnapshots.has(arr) && budget.limits.maxExpansionBytes === Infinity && budget.limits.maxExpansionFields === Infinity) {
          deferArrayRestore(binding, arr, budget.signal);
        } else if (isAssoc) {
          for (const key of arr.keyOrder ?? Object.keys(arr.elements)) {
            const val = arr.elements[key];
            if (val === undefined) continue;
            if (arr.keyEncoding === "hex" && key.length / 2 > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
            const keyValue = arr.keyEncoding === "hex" ? shellValueFromBytes(encodeBytes(key, "hex")) : key;
            const index = await binding.keyIndex(keyValue, operation, budget.signal, true);
            if (index !== undefined) {
              const token = val === null ? undefined : await valueToken(binding.owner, restoreValue(val, budget), budget.signal);
              try {
                binding.insert(index, token);
              } catch (error) {
                token?.release();
                throw error;
              }
            }
          }
        } else {
          for (const [idxStr, val] of Object.entries(arr.elements)) {
            const index = numericIndex({ source: idxStr, decimal: idxStr });
            if (index !== undefined && index >= 0) {
              const token = val === null ? undefined : await valueToken(binding.owner, restoreValue(val, budget), budget.signal);
              try {
                binding.insert(index, token);
              } catch (error) {
                token?.release();
                throw error;
              }
            }
          }
        }
        await store.publish(name, binding, tickets, prepared);
        if (capturedArraySnapshots.has(arr)) {
          cachedArraySnapshots.set(binding, { snapshot: arr, version: binding.version, assigned: arr.assigned !== false });
        }
      }
    } finally {
      try {
        await operation.close();
      } finally {
        holding.release();
      }
    }
  }
  tracked.globIgnoreActive = snapshot.globIgnoreActive ?? Boolean(tracked.variables.GLOBIGNORE);
  return tracked;
}
