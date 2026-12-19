import type { State } from "./runtime.js";

export const setOptionFlags = {
  a: "allexport", b: "notify", e: "errexit", f: "noglob", h: "hashall",
  k: "keyword", m: "monitor", n: "noexec", p: "privileged", t: "onecmd",
  u: "nounset", v: "verbose", x: "xtrace", B: "braceexpand", C: "noclobber",
  H: "histexpand", P: "physical",
} as const;
const setOptionFlagEntries = Object.entries(setOptionFlags);

const setOptionDefaults = {
  allexport: false, braceexpand: true, emacs: false, errexit: false, hashall: true,
  histexpand: false, history: false, ignoreeof: false, "interactive-comments": false,
  keyword: false, monitor: false, noclobber: false, noexec: false, noglob: false,
  nolog: false, notify: false, nounset: false, onecmd: false, physical: false,
  pipefail: false, posix: false, privileged: false, verbose: false, vi: false, xtrace: false,
};
const shoptOptionDefaults = {
  cdable_vars: false, checkhash: false, dotglob: false, expand_aliases: false,
  extglob: false, failglob: false, globskipdots: true, globstar: false,
  inherit_errexit: false, lastpipe: false, localvar_inherit: false, localvar_unset: false,
  nocaseglob: false, nocasematch: false, nullglob: false, patsub_replacement: true,
  shift_verbose: false, sourcepath: true, varredir_close: false, xpg_echo: false,
};

type OptionName = keyof typeof setOptionDefaults | keyof typeof shoptOptionDefaults;

export function shellOptionFlags(state: State): string {
  let flags = "";
  for (const [flag, name] of setOptionFlagEntries) {
    if (setOptionDefaults[name] ? state[name] !== false : state[name]) flags += flag;
  }
  return flags;
}

export function shellOptionEnabled(state: State, name: string, setNamespace: boolean): boolean {
  const extension = (setNamespace ? state.extensions?.options : state.extensions?.shoptOptions)?.get(name);
  if (extension) return extension.enabled;
  const defaults: Partial<Record<OptionName, boolean>> = setNamespace ? setOptionDefaults : shoptOptionDefaults;
  if (!Object.hasOwn(defaults, name)) return false;
  const option = name as OptionName;
  return defaults[option] ? state[option] !== false : !!state[option];
}

export function shellOptions(state: State, setNamespace: boolean): Map<string, { enabled: boolean }> {
  const options = new Map<string, { enabled: boolean }>();
  const defaults = setNamespace ? setOptionDefaults : shoptOptionDefaults;
  for (const name of Object.keys(defaults) as OptionName[]) {
    options.set(name, {
      get enabled() { return shellOptionEnabled(state, name, setNamespace); },
      set enabled(value) {
        if (name === "posix" && value && !state.posix) {
          state.inherit_errexit = true;
          state.expand_aliases = true;
        }
        state[name] = value;
      },
    });
  }
  for (const [name, option] of (setNamespace ? state.extensions?.options : state.extensions?.shoptOptions) ?? []) options.set(name, option);
  return options;
}

export function installOptionVariables(state: State): void {
  for (const name of ["SHELLOPTS", "BASHOPTS"]) {
    const setNamespace = name === "SHELLOPTS";
    const names = Object.keys(setNamespace ? setOptionDefaults : shoptOptionDefaults);
    const enabled = new Set<string>();
    let value = "";
    Object.defineProperty(state.variables, name, {
      configurable: true,
      enumerable: true,
      get() {
        // Read live values so direct state changes and scope restoration stay visible.
        let changed = false;
        for (const option of enabled) {
          if (!shellOptionEnabled(state, option, setNamespace)) {
            enabled.delete(option);
            changed = true;
          }
        }
        for (const option of names) {
          if (!enabled.has(option) && shellOptionEnabled(state, option, setNamespace)) {
            enabled.add(option);
            changed = true;
          }
        }
        for (const [option, setting] of (setNamespace ? state.extensions?.options : state.extensions?.shoptOptions) ?? []) {
          if (!enabled.has(option) && setting.enabled) {
            enabled.add(option);
            changed = true;
          }
        }
        if (changed) value = [...enabled].sort().join(":");
        return value;
      },
    });
    (state.readonlyVariables ??= new Set()).add(name);
  }
}
