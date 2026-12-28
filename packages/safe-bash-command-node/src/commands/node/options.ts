import { UsageError } from 'safe-bash-io-engine/internal';
import type { Invocation } from '../safejs/options.js';

export function nodeInvocation(args: readonly string[], metadata: import("../safejs/types.js").SafeJsRuntime<unknown>["node"], sourceMapsSupported = true): Invocation & { implicitStdin?: boolean } {
  let source: string | undefined;
  let print = false;
  let check = false;
  let sourceMaps = false;
  const preloads: string[] = [];
  const nodeOptions: string[] = [];
  const envFiles: { path: string; optional: boolean }[] = [];
  let inputType: "module" | "commonjs" | undefined;
  let index = 0;
  for (; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--") { index++; break; }
    if (argument === "-h" || argument === "--help") return { file: "-", args: [], print: false, help: true };
    if (argument === "-v" || argument === "--version") {
      if (!metadata?.version) throw new UsageError("inject runtime.node.version to report the actual runtime identity");
      return { file: "-", args: [], print: false, help: false, output: metadata.version + "\n" };
    }
    if (argument === "--completion-bash") {
      const flags = ["--help", "--version", "--completion-bash", "--check", "--eval", "--print", "--input-type", "--require", ...(sourceMapsSupported ? ["--enable-source-maps"] : []), "--env-file", "--env-file-if-exists", ...Object.keys(metadata?.options ?? {})];
      return { file: "-", args: [], print: false, help: false, output: `_node_complete() {\n  local cur_word="\${COMP_WORDS[COMP_CWORD]}"\n  COMPREPLY=( $(compgen -W '${flags.join(" ")}' -- "$cur_word") )\n}\ncomplete -F _node_complete node\n` };
    }
    const equal = argument.indexOf("=");
    const flag = equal < 0 ? argument : argument.slice(0, equal);
    if (flag === "--env-file" || flag === "--env-file-if-exists") {
      const path = equal < 0 ? args[++index] : argument.slice(equal + 1);
      if (!path) throw new UsageError(`${flag} requires a file operand`);
      envFiles.push({ path, optional: flag === "--env-file-if-exists" });
      continue;
    }
    if (Object.hasOwn(metadata?.options ?? {}, flag)) {
      const kind = metadata!.options![flag];
      if (kind === "boolean") {
        if (equal >= 0) throw new UsageError(`${flag} does not accept a value`);
        nodeOptions.push(flag);
      } else {
        const value = equal < 0 ? args[++index] : argument.slice(equal + 1);
        if (!value || value.startsWith("--")) throw new UsageError(`${flag} requires a value`);
        nodeOptions.push(flag + "=" + value);
      }
      continue;
    }
    if (argument === "--enable-source-maps") {
      if (!sourceMapsSupported) throw new UsageError("--enable-source-maps is not yet supported in QuickJS-NG");
      sourceMaps = true; continue;
    }
    if (argument === "--require" || argument.startsWith("--require=") || argument.startsWith("-r")) {
      const name = argument === "--require" || argument === "-r" ? args[++index]
        : argument.startsWith("--require=") ? argument.slice(10) : argument.slice(2);
      if (!name) throw new UsageError(`${argument} requires a module operand`);
      preloads.push(name);
      continue;
    }
    if (argument === "--input-type" || argument.startsWith("--input-type=")) {
      const value = argument === "--input-type" ? args[++index] : argument.slice(13);
      if (value !== "module" && value !== "commonjs") throw new UsageError("node supports --input-type=module or --input-type=commonjs");
      inputType = value;
      continue;
    }
    if (argument === "--check" || argument === "-c") {
      if (source !== undefined) throw new UsageError("conflicting source selectors");
      check = true;
      continue;
    }
    const mode = argument === "--eval" || argument.startsWith("--eval=") || argument.startsWith("-e") ? "eval"
      : argument === "--print" || argument.startsWith("--print=") || argument.startsWith("-p") ? "print" : undefined;
    if (mode) {
      if (source !== undefined || check) throw new UsageError("conflicting source selectors");
      print ||= mode === "print";
      if ((argument === "-p" || argument === "--print") && (args[index + 1] === "-e" || args[index + 1] === "--eval")) continue;
      const equal = argument.indexOf("=");
      source = argument.startsWith("--") ? equal >= 0 ? argument.slice(equal + 1) : args[++index]
        : argument.length > 2 && argument !== "-pe" ? argument.slice(2) : args[++index];
      if (source === undefined) throw new UsageError(`${argument} requires JavaScript source`);
      continue;
    }
    if (argument !== "-" && argument.startsWith("-")) throw new UsageError(`unsupported node option '${argument}'`);
    break;
  }
  if (source !== undefined) return { source, file: print ? "<node -p>" : "<node -e>", args: args.slice(index), print, help: false, preloads, sourceMaps, nodeOptions, envFiles, ...(inputType ? { inputType } : {}) };
  if (inputType === "commonjs" && args[index] !== undefined && args[index] !== "-") throw new UsageError("--input-type can only be used with eval, print or stdin source");
  return { file: args[index] ?? "-", implicitStdin: args[index] === undefined, args: args.slice(index + 1), print: false, help: false, check, preloads, sourceMaps, nodeOptions, envFiles, ...(inputType ? { inputType } : {}) };
}
