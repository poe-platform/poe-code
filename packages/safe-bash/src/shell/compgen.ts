import { accessFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import { signalName } from "safe-bash-command-timeout/signal";
import { getCommandArguments, type CommandContext } from "../contracts/command.js";
import { writeBytes, writeText } from "../contracts/io.js";
import { ACCESS_MODES } from "../contracts/filesystem.js";
import { concatShellValues, shellValueByteLength, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { latin1Bytes, latin1Text } from "../byte-encoding.js";
import { writeDiagnostic } from "../escaping.js";
import { arrayStore } from "./arrays/state.js";
import { byteLocale } from "./locale.js";
import { parseArraySubscript, parseCompletionWords } from "./parser.js";
import { compilePattern, patternText } from "./pattern.js";
import { isShellIdentifier, shellBuiltinNames, shellKeywords, sortExpansionStrings, valueScope, writableVariableAttributes } from "./runtime.js";
import type { IO, Runtime, SavedVariable, State } from "./runtime.js";
import { shellOptions } from "./options.js";
import { yieldTurn } from "../contracts/yield.js";

const actions = ["alias", "arrayvar", "binding", "builtin", "disabled", "enabled", "export", "function", "group", "helptopic", "hostname", "job", "keyword", "running", "service", "setopt", "shopt", "signal", "stopped", "user", "variable", "command", "file", "directory"];
const shortActions: Record<string, string> = { a: "alias", b: "builtin", c: "command", d: "directory", e: "export", f: "file", g: "group", j: "job", k: "keyword", s: "service", u: "user", v: "variable" };
const completionOptions = new Set(["bashdefault", "default", "dirnames", "filenames", "fullquote", "noquote", "nosort", "nospace", "plusdirs"]);
const usage = "compgen: usage: compgen [-V varname] [-abcdefgjksuv] [-o option] [-A action] [-G globpat] [-W wordlist] [-F function] [-C command] [-X filterpat] [-P prefix] [-S suffix] [word]\n";

export async function compgenBuiltin(runtime: Runtime, context: CommandContext & IO, state: State, assignments: Map<string, SavedVariable>): Promise<number> {
  const selected = new Set<string>();
  const options = new Set<string>();
  const argumentsByFlag = new Map<string, string>();
  const rawArguments = getCommandArguments(context).values;
  const rawByFlag = new Map<string, ShellValue>();
  let offset = 0;
  let requested = false;
  const error = async (message: string, status = 2, showUsage = false): Promise<number> => {
    await runtime.diagnostic(context, `compgen: ${message}`);
    if (showUsage) await writeDiagnostic(context.stderr, usage);
    return status;
  };
  while (offset < context.args.length) {
    const option = context.args[offset]!;
    if (option === "--") { offset++; break; }
    if (option === "--help") {
      await writeText(context.stdout, `${usage}Generate possible completion matches for WORD.\n\nActions select names from the current shell and its filesystem. -W expands a\nword list, -G expands a pathname pattern, -F calls a shell function, and -C\nruns a command. -X removes matching candidates; -P and -S add affixes.\n-V stores the matches in an indexed array instead of printing them.\n\nExit status: success if a match is generated; failure otherwise.\n`);
      return 2;
    }
    if (!option.startsWith("-") || option === "-") break;
    requested = true;
    offset++;
    for (let index = 1; index < option.length; index++) {
      const flag = option[index]!;
      const action = shortActions[flag];
      if (action) { selected.add(action); continue; }
      if (!"AoGWFCXPSV".includes(flag)) return error(`-${flag}: invalid option`, 2, true);
      const value = index + 1 < option.length ? option.slice(index + 1) : context.args[offset++];
      if (value === undefined) return error(`-${flag}: option requires an argument`, 2, true);
      if (flag === "A") {
        if (!actions.includes(value)) return error(`${value}: invalid action name`);
        selected.add(value);
      } else if (flag === "o") {
        if (!completionOptions.has(value)) return error(`${value}: invalid option name`);
        options.add(value);
      } else {
        argumentsByFlag.set(flag, value);
        const raw = rawArguments[offset - 1]!;
        rawByFlag.set(flag, index + 1 < option.length
          ? typeof raw === "string" ? raw.slice(index + 1) : shellValueFromBytes(shellValueBytes(raw).subarray(index + 1), context[valueScope])
          : raw);
      }
      break;
    }
  }
  if (!requested) return 0;
  const destination = argumentsByFlag.get("V");
  if (destination !== undefined && !isShellIdentifier(destination)) return error(`\`${destination}': not a valid identifier`);
  const word = context.args[offset] ?? "";
  const wordValue = rawArguments[offset] ?? "";
  const allocation = runtime.budget.values.scope();
  const releases: (() => void)[] = [];
  const io = { ...context, [valueScope]: allocation };
  const work = { remaining: Math.min(Number.MAX_SAFE_INTEGER, runtime.budget.limits.maxExpansionBytes * 8 + 1024), signal: runtime.signal, allocation, exhausted: (): never => runtime.budget.fail("maxExpansionBytes") };
  let candidates: ShellValue[] = [];
  let retry = false;
  let bytes = 0;
  let steps = 0;
  const checkpoint = async (): Promise<void> => {
    runtime.signal.throwIfAborted();
    runtime.budget.cpuCheckpoint();
    if (++steps % 256 === 0) await yieldTurn(runtime.signal);
  };
  const add = async (value: ShellValue, prefix = true): Promise<void> => {
    await checkpoint();
    if (prefix) {
      if (typeof value === "string" && typeof wordValue === "string") { if (!value.startsWith(wordValue)) return; }
      else {
        const candidateBytes = shellValueBytes(value), prefixBytes = shellValueBytes(wordValue);
        if (candidateBytes.length < prefixBytes.length) return;
        for (let index = 0; index < prefixBytes.length; index++) { if (candidateBytes[index] !== prefixBytes[index]) return; if (index % 1024 === 0) await checkpoint(); }
      }
    }
    const size = shellValueByteLength(value);
    if (candidates.length >= runtime.budget.limits.maxExpansionFields) runtime.budget.fail("maxExpansionFields");
    if (size > runtime.budget.limits.maxExpansionBytes - bytes) runtime.budget.fail("maxExpansionBytes");
    bytes += size;
    allocation.reserve(size * 2 + 32, 0);
    releases.push(runtime.budget.memoryBudget.reserve(size * 2 + 64));
    candidates.push(value);
  };
  const builtins = function* (): Generator<string> {
    yield* shellBuiltinNames;
    for (const name of state.extensions?.builtins.keys() ?? []) if (!shellBuiltinNames.has(name)) yield name;
  };
  const names = async (values: Iterable<string>, sorted = true): Promise<void> => {
    const start = candidates.length;
    for (const value of values) await add(value);
    if (sorted) {
      allocation.reserve((candidates.length - start) * 8, 0);
      const found = candidates.slice(start).map(shellValueText);
      await sortExpansionStrings(found, work, true);
      for (let index = 0; index < found.length; index++) { await checkpoint(); candidates[start + index] = found[index]!; }
    }
  };
  const missing = (reason: unknown): boolean => {
    runtime.signal.throwIfAborted();
    return !!reason && typeof reason === "object" && "code" in reason && ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(String(reason.code));
  };
  const files = async (prefix: string, kind: "file" | "directory" | "executable", displayPrefix = prefix): Promise<void> => {
    const slash = prefix.lastIndexOf("/");
    let directory = prefix.slice(0, slash + 1);
    if (directory && displayPrefix === prefix) {
      const parsed = parseArraySubscript(directory, runtime.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob);
      const first = parsed.parts[0];
      const namedHome = first?.kind === "text" && !first.quoted && first.value.startsWith("~") && first.value.includes("/");
      directory = shellValueText((await runtime.valueWord(parsed, state, { ...io, completionDirectory: true }, false))[0] ?? "");
      const homeSlash = directory.indexOf("/");
      if (namedHome && directory.startsWith("~") && homeSlash > 1) {
        const home = await database("/etc/passwd", "home", directory.slice(1, homeSlash));
        if (home !== undefined) directory = home + directory.slice(homeSlash);
      }
    }
    const leaf = prefix.slice(slash + 1);
    const shownDirectory = displayPrefix.slice(0, displayPrefix.lastIndexOf("/") + 1);
    const path = directory.startsWith("/") ? directory : `${state.cwd}/${directory || "."}`;
    let listing: Awaited<ReturnType<typeof readDirectory>>;
    try { listing = await readDirectory(runtime.fs, path, { signal: runtime.signal, memoryBudget: runtime.budget.memoryBudget }); }
    catch (reason) { if (missing(reason)) return; throw reason; }
    try {
      const entries = leaf.startsWith(".") ? [{ name: ".", type: "directory" }, { name: "..", type: "directory" }, ...listing] : listing;
      for (const entry of entries) {
        await checkpoint();
        if (!entry.name.startsWith(leaf)) continue;
        if (kind !== "file") {
          let stat;
          try { stat = await statFusePath(runtime.fs, `${path}/${entry.name}`, { signal: runtime.signal }); }
          catch (reason) { if (missing(reason)) continue; throw reason; }
          if (kind === "directory" ? stat.type !== "directory" : stat.type === "directory" ? !displayPrefix.includes("/") : stat.type !== "file") continue;
          if (kind === "executable" && stat.type === "file") {
            try { await accessFusePath(runtime.fs, `${path}/${entry.name}`, ACCESS_MODES.X_OK, { signal: runtime.signal }); }
            catch (reason) { if (missing(reason)) continue; throw reason; }
          }
        }
        await add(`${shownDirectory}${entry.name}`, false);
      }
    } finally { listing[Symbol.dispose](); }
  };
  const database = async (path: string, action: string, leader = "", visited = new Set<string>()): Promise<string | undefined> => {
    await checkpoint();
    if (!path.startsWith("/")) path = `${state.cwd}/${path}`;
    if (visited.has(path)) return;
    if (visited.size >= runtime.budget.limits.maxExpansionFields) runtime.budget.fail("maxExpansionFields");
    allocation.reserve(path.length * 2 + 64, 0);
    visited.add(path);
    let content: string;
    let release: (() => void) | undefined;
    try {
      const stat = await statFusePath(runtime.fs, path, { signal: runtime.signal });
      if (stat.size > runtime.budget.limits.maxExpansionBytes) runtime.budget.fail("maxExpansionBytes");
      if (stat.size > BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 64))) runtime.budget.fail("maxMemoryBytes");
      // Includes decoded text, line/field strings, and their array slots.
      release = runtime.budget.memoryBudget.reserve(Number(stat.size) * 64 + 64);
      content = new TextDecoder().decode(await readFuseFile(runtime.fs, path, { signal: runtime.signal, maxBytes: runtime.budget.limits.maxExpansionBytes }));
      for (const line of content.split("\n")) {
        await checkpoint();
        if (action === "user" || action === "group" || action === "home") {
          if (line.includes(":")) {
            const name = line.slice(0, line.indexOf(":"));
            if (action === "home") { if (name === leader) return line.split(":")[5]; }
            else await add(leader + name);
          }
        } else {
          const fields = line.split("#", 1)[0]!.trim().split(/\s+/u);
          if (action === "hostname" && fields[0] === "$include" && fields[1]) {
            await database(fields[1], action, leader, visited);
          } else if (fields.length > 1) {
            if (action === "service") { await add(fields[0]!); for (const name of fields.slice(2)) await add(name); }
            else for (const name of fields.slice(1)) await add(leader + name);
          }
        }
      }
    } catch (reason) { if (!missing(reason)) throw reason; }
    finally { release?.(); }
  };
  const generate = async (action: string): Promise<void> => {
    if (action === "alias") await names(state.aliases?.keys() ?? []);
    else if (action === "keyword") await names(shellKeywords, false);
    else if (action === "function") await names(state.functions.keys());
    else if (["builtin", "enabled", "disabled", "helptopic"].includes(action)) {
      await names((function* () {
        for (const name of builtins()) {
          if (action === "enabled" && state.disabledBuiltins?.has(name) || action === "disabled" && !state.disabledBuiltins?.has(name)) continue;
          yield name;
        }
      })());
    } else if (action === "setopt" || action === "shopt") await names(shellOptions(state, action === "setopt").keys());
    else if (action === "export" || action === "arrayvar" || action === "variable") {
      for await (const name of runtime.prefixNames(word, state)) {
        if (action === "export" && !state.exported.has(name)) continue;
        if (action === "arrayvar" && !arrayStore(state)?.get(name) && runtime.presenceArrayLength(state, name) === undefined) continue;
        await add(name);
      }
    } else if (action === "file" || action === "directory") await files(word, action);
    else if (action === "command") {
      if (word.includes("/")) { await files(word, "executable"); return; }
      await generate("alias");
      await generate("keyword");
      await generate("function");
      await generate("enabled");
      await names(new Set([...runtime.commands.list().map(command => command.name), "bash", "sh", "zsh"]));
      const path = state.variables.PATH ?? (state.pathUnset ? undefined : "/bin:/usr/bin");
      if (path !== undefined) for (const directory of path.split(":")) await files(`${directory || "."}/${word}`, "executable", word);
    } else if (action === "user" || action === "group" || action === "service" || action === "hostname") {
      await database(action === "user" ? "/etc/passwd" : action === "group" ? "/etc/group" : action === "service" ? "/etc/services" : state.variables.HOSTFILE || "/etc/hosts", action);
    } else if (action === "signal") {
      const seen = new Set<string>();
      await add("EXIT");
      seen.add("EXIT");
      for (let number = 1; number <= 31; number++) { const name = `SIG${signalName(number)}`; await add(name); seen.add(name); }
      for (let number = 34; number <= 64; number++) await add(number === 34 ? "SIGRTMIN" : number === 64 ? "SIGRTMAX" : number <= 49 ? `SIGRTMIN+${number - 34}` : `SIGRTMAX-${64 - number}`);
      for (const entry of state.extensions?.entries ?? []) {
        for (const value of entry.instance.completions?.(action) ?? []) if (!seen.has(value)) { await add(value); seen.add(value); }
      }
      return;
    }
    for (const entry of state.extensions?.entries ?? []) {
      for (const value of entry.instance.completions?.(action) ?? []) await add(value);
    }
  };
  try {
    for (const flag of ["F", "C"]) if (argumentsByFlag.has(flag)) await runtime.diagnostic(context, `compgen: warning: -${flag} option may not work as you expect`);
    for (const action of actions) if (selected.has(action)) await generate(action);
    const glob = argumentsByFlag.get("G");
    if (glob !== undefined) {
      const globState = Object.assign(Object.create(state) as State, { noglob: false, nullglob: true, failglob: false, globIgnoreActive: false });
      const matches = await runtime.glob(glob, glob, globState);
      for (const candidate of matches) {
        if (candidate === glob && !/[*?[]/u.test(glob)) {
          try { await statFusePath(runtime.fs, candidate.startsWith("/") ? candidate : `${state.cwd}/${candidate}`, { signal: runtime.signal, followFinal: false }); }
          catch (reason) { if (missing(reason)) continue; throw reason; }
        }
        await add(candidate, false);
      }
    }
    const wordlist = argumentsByFlag.get("W");
    if (wordlist !== undefined) {
      const raw = rawByFlag.get("W")!;
      for (const parsed of parseCompletionWords(typeof raw === "string" ? raw : latin1Text(shellValueBytes(raw)), state.variables.IFS ?? " \t\n", runtime.budget.parsing, byteLocale(state.variables), state.depth, state.extensions?.syntax, !!state.extglob, typeof raw !== "string")) {
        for (const candidate of await runtime.valueWord(parsed, state, { ...io, completionWordList: true })) await add(candidate);
      }
    }
    const callback = argumentsByFlag.get("F");
    if (callback !== undefined) {
      if (!state.functions.has(callback)) await runtime.diagnostic(context, `completion: function \`${callback}' not found`);
      else {
        for (const [name, value] of [["COMP_LINE", ""], ["COMP_POINT", "0"], ["COMP_KEY", "0"], ["COMP_TYPE", "0"], ["COMP_CWORD", "-1"]]) await runtime.writeVariable(state, name!, value!, io);
        await runtime.arrayAssignment({ kind: "compound", name: "COMP_WORDS", append: false, entries: [] }, state, io);
        try {
          const status = await runtime.dispatch(callback, ["compgen", word, ""], state, io, new Map(), false, ["compgen", wordValue, ""]);
          if (status === 124) { candidates = []; retry = true; }
          if (!retry && !arrayStore(state)?.get("COMPREPLY")?.associative) {
            for (const candidate of await runtime.arrayMembers("COMPREPLY", state, io)) await add(candidate, false);
          }
        } finally {
          await runtime.dispatch("unset", ["-v", "COMPREPLY", "COMP_LINE", "COMP_POINT", "COMP_KEY", "COMP_TYPE", "COMP_CWORD", "COMP_WORDS"], state, io, new Map(), true, undefined, undefined, false, true);
        }
      }
    }
    const command = argumentsByFlag.get("C");
    if (!retry && command !== undefined) {
      const rawCommand = rawByFlag.get("C")!;
      const raw = typeof wordValue !== "string" || typeof rawCommand !== "string";
      const argument = raw ? latin1Text(shellValueBytes(wordValue)) : word;
      let quotedBytes = shellValueByteLength(wordValue);
      for (let index = 0; index < argument.length; index++) { if (argument[index] === "'") quotedBytes += 3; if (index % 1024 === 0) await checkpoint(); }
      const sourceBytes = shellValueByteLength(rawCommand) + quotedBytes + 128;
      if (sourceBytes > runtime.budget.limits.maxExpansionBytes) runtime.budget.fail("maxExpansionBytes");
      allocation.reserve(sourceBytes * 4, 0);
      releases.push(runtime.budget.memoryBudget.reserve(sourceBytes * 4));
      const quoted = argument.replaceAll("'", "'\\''");
      const parsed = parseArraySubscript(`$(COMP_LINE='' COMP_POINT=0 COMP_KEY=0 COMP_TYPE=0; export COMP_LINE COMP_POINT COMP_KEY COMP_TYPE\n${raw ? latin1Text(shellValueBytes(rawCommand)) : command} 'compgen' '${quoted}' ''\n)`, runtime.budget.parsing, byteLocale(state.variables), state.depth, raw, state.extensions?.syntax, !!state.extglob);
      let outputValue: ShellValue = "";
      try { [outputValue = ""] = await runtime.valueWord(parsed, state, io, false); }
      finally { await runtime.dispatch("unset", ["-v", "COMP_LINE", "COMP_POINT", "COMP_KEY", "COMP_TYPE", "COMP_CWORD", "COMP_WORDS"], state, io, new Map(), true, undefined, undefined, false, true); }
      const output = typeof outputValue === "string" ? outputValue : latin1Text(shellValueBytes(outputValue));
      let start = 0;
      for (let index = 0; index <= output.length; index++) {
        await checkpoint();
        if (output[index] === "\\" && index + 1 < output.length) { index++; continue; }
        if (index === output.length || output[index] === "\n") {
          if (start < index) await add(typeof outputValue === "string" ? output.slice(start, index) : shellValueFromBytes(latin1Bytes(output.slice(start, index)), allocation), false);
          start = index + 1;
        }
      }
    }
    const filter = argumentsByFlag.get("X");
    if (!retry && filter !== undefined) {
      const invert = filter.startsWith("!");
      const rawFilter = rawByFlag.get("X")!;
      const raw = typeof rawFilter !== "string" || typeof wordValue !== "string";
      const source = raw ? latin1Text(shellValueBytes(rawFilter)) : filter;
      const replacement = raw ? latin1Text(shellValueBytes(wordValue)) : word;
      let pattern = "";
      let patternBytes = 0;
      for (let index = invert ? 1 : 0; index < source.length; index++) {
        await checkpoint();
        const character = source[index]!;
        let fragment: string;
        if (character === "\\" && index + 1 < source.length) { const next = source[++index]!; fragment = next === "&" ? "&" : `\\${next}`; }
        else fragment = character === "&" ? replacement : character;
        patternBytes += raw ? fragment.length : shellValueByteLength(fragment);
        if (patternBytes > runtime.budget.limits.maxExpansionBytes) runtime.budget.fail("maxExpansionBytes");
        allocation.reserveBytes(fragment.length * 2);
        releases.push(runtime.budget.memoryBudget.reserve(fragment.length * 2 + 32));
        pattern += fragment;
      }
      const bytes = raw || byteLocale(state.variables);
      const matcher = await compilePattern(raw ? pattern : await patternText(pattern, bytes, work), work, !!state.nocasematch, !!state.extglob, false, false, !bytes);
      let byteMatcher: Awaited<ReturnType<typeof compilePattern>> | undefined;
      const retained: ShellValue[] = [];
      for (const candidate of candidates) {
        const match = bytes || typeof candidate === "string" ? matcher : byteMatcher ??= await compilePattern(await patternText(pattern, true, work), work, !!state.nocasematch, !!state.extglob);
        const text = bytes || typeof candidate !== "string" ? latin1Text(shellValueBytes(candidate)) : candidate;
        if (Boolean(await match(text)) === invert) retained.push(candidate);
      }
      candidates = retained;
    }
    const prefix = argumentsByFlag.get("P") ?? "";
    const suffix = argumentsByFlag.get("S") ?? "";
    if (!retry && (prefix || suffix)) {
      const previous = candidates;
      candidates = [];
      bytes = 0;
      for (const candidate of previous) await add(concatShellValues([rawByFlag.get("P") ?? "", candidate, rawByFlag.get("S") ?? ""], allocation), false);
    }
    if (!retry && (options.has("plusdirs") || options.has("dirnames") && candidates.length === 0)) await files(word, "directory");
    if (!retry && candidates.length === 0 && options.has("bashdefault")) {
      if (word.startsWith("$")) {
        const braces = word.startsWith("${");
        for await (const name of runtime.prefixNames(word.slice(braces ? 2 : 1), state)) await add(braces ? `\${${name}}` : `$${name}`, false);
      } else if (word.startsWith("~") && !word.includes("/")) await database("/etc/passwd", "user", "~");
      else if (word.startsWith("@")) await database(state.variables.HOSTFILE || "/etc/hosts", "hostname", "@");
    }
    if (!retry && candidates.length === 0 && options.has("default")) await files(word, "file");
    if (destination !== undefined) {
      const name = runtime.referenceName(state, destination);
      if (!isShellIdentifier(name)) return error(`\`${name}': not a valid identifier`, 1);
      if (state.readonlyVariables?.has(name)) { await runtime.diagnostic(context, `${name}: readonly variable`); return 1; }
      if (arrayStore(state)?.get(name)?.associative) return error(`${name}: not an indexed array`, 1);
      if (state.variableAttributes?.get(name)?.includes("n")) {
        await runtime.diagnostic(context, `warning: ${name}: removing nameref attribute`);
        writableVariableAttributes(state).set(name, state.variableAttributes.get(name)!.replaceAll("n", ""));
      }
      await runtime.arrayAssignment({ kind: "compound", name, append: false, entries: candidates.map(value => ({ value: { offset: 0, parts: [{ kind: "text", value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }] } })) }, state, io);
      const saved = assignments.get(name);
      if (saved) delete saved.superseded;
    } else for (const candidate of candidates) await writeBytes(context.stdout, shellValueBytes(concatShellValues([candidate, "\n"], allocation)));
    return candidates.length ? 0 : 1;
  } finally {
    for (const release of releases) release();
    allocation.close();
  }
}
