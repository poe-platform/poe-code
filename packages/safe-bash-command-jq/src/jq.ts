import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { utf8ByteLength, concatBytes, bytesFrom } from "safe-bash-byte-engine";
import { FsError, readBytes, writeBytes, toByteSource, type ByteSource, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { pathOf } from "safe-bash-io-engine/internal";
import { dirname, joinPath, resolvePath } from "safe-bash-contracts/path";
import { escapeText, writeDiagnostic } from "safe-bash-contracts/escaping";
import { Budget, copyObject, JqHalt, JqError, JqLimitError, object, put, resolveJqLimits, truth, wellFormed, type InputLocation, type JqLimits, type Json, type StructuredCommandsOptions } from "safe-bash-query-engine/limits";
import { jsonFragments, jsonValues, parseJson, rawValues, renderJsonFragment, stringify, type JsonFormat } from "safe-bash-query-engine/input";
import { isNumber, numberText } from "safe-bash-query-engine/numbers";
import { Interpreter } from "safe-bash-query-engine/interpreter";
import { moduleMetadata, moduleProgram, parse, type Ast } from "safe-bash-query-engine/parser";
import { equal, sortObjectKeys } from "safe-bash-query-engine/values";
import { encodeOutput } from "./output.js";
import { JQ_BUILD_CONFIGURATION, JQ_HELP } from "./help.js";

const DEFAULT_INTERPRETER_RUN = Interpreter.prototype.run;
const JQ_LONG_FLAGS: Readonly<Record<string, string>> = {
  "--raw-output": "r", "--raw-input": "R", "--join-output": "j", "--compact-output": "c",
  "--from-file": "f", "--sort-keys": "S", "--slurp": "s", "--null-input": "n", "--exit-status": "e",
  "--ascii-output": "a", "--color-output": "C", "--monochrome-output": "M", "--version": "V", "--help": "h",
};
const OUT_BUF_SIZE = 64 * 1024;
let sharedJqOutBuf: Uint8Array | null = null;
let sharedJqOutBufInUse = false;
interface Options {
  version?: boolean;
  help?: boolean;
  buildConfiguration?: boolean;
  runTests?: string[];
  stream: boolean;
  streamErrors: boolean;
  sequence: boolean;
  raw: boolean;
  unbuffered: boolean;
  rawInput: boolean;
  joinOutput: boolean;
  rawOutput0: boolean;
  monochrome: boolean;
  format: JsonFormat;
  sortKeys: boolean;
  slurp: boolean;
  nullInput: boolean;
  exitStatus: boolean;
  source: string | undefined;
  programFile: string | undefined;
  files: string[];
  moduleDirectories: string[];
  variables: Map<string, Json>;
}
function colorsFor(value: string): string[] | undefined {
  const colors: string[] = [];
  // jq accepts eight SGR fields, each at most twelve ASCII digits/semicolons.
  for (let offset = 0; offset < value.length && colors.length < 8; offset++) {
    const start = offset;
    while (offset < value.length && value[offset] !== ":") {
      const code = value.charCodeAt(offset);
      if (offset - start === 12 || (code !== 59 && (code < 48 || code > 57))) return undefined;
      offset++;
    }
    colors.push("\x1b[" + value.slice(start, offset) + "m");
  }
  return colors;
}
function argumentsFor(context: CommandContext, budget: Budget): Options | Promise<Options> {
  const args = context.args;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--rawfile" || a === "--slurpfile") return argumentsForAsync(context, budget);
  }
  budget.collection(args.length);
  let argumentBytes = 0;
  for (const argument of args) {
    argumentBytes += utf8ByteLength(argument);
    if (argumentBytes > budget.limits.maxInputBytes) throw new JqLimitError("maxInputBytes");
  }
  const options: Options = { stream: false, streamErrors: false, sequence: false, raw: false, unbuffered: false, rawInput: false, joinOutput: false, rawOutput0: false, monochrome: false, format: { indent: "  ", ascii: false, color: false }, sortKeys: false, slurp: false, nullInput: false, exitStatus: false, source: undefined, programFile: undefined, files: [], moduleDirectories: [], variables: new Map() };
  let named: ReturnType<typeof object> | undefined;
  const positional: Json[] = [];
  let positionalMode: "--args" | "--jsonargs" | undefined;
  let ended = false;
  let fromFile = false;
  let variableBytes = 0;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    const operand = (): string => { const value = args[++index]; if (value === undefined) throw new JqError(`${argument} requires an operand`, 2); return value; };
    if (!ended && argument === "--") { ended = true; continue; }
    if (!ended && argument === "--build-configuration") { options.buildConfiguration = true; return options; }
    if (!ended && argument === "--run-tests") { options.runTests = args.slice(index + 1); return options; }
    if (!ended && (argument === "--args" || argument === "--jsonargs")) { positionalMode = argument; continue; }
    if (!ended && argument.startsWith("-L")) {
      options.moduleDirectories.push(argument === "-L" ? operand() : argument.slice(2));
      continue;
    }
    if (!ended && (argument === "--arg" || argument === "--argjson")) {
      const name = operand(); const text = operand();
      budget.text(name); budget.text(text);
      if (argument === "--argjson" && options.variables.has(name)) continue;
      let value: Json;
      try { value = argument === "--arg" ? text : parseJson(text, budget); }
      catch (error) { if (error instanceof JqLimitError) throw error; throw new JqError("invalid JSON text passed to --argjson\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq", 2); }
      if (!wellFormed(name) || (typeof value === "string" && !wellFormed(value))) throw new JqError("arguments must contain well-formed Unicode", 2);
      variableBytes += utf8ByteLength(name) + budget.value(value);
      if (variableBytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      if (!options.variables.has(name)) { options.variables.set(name, value); put((named ??= object()), name, value); }
      continue;
    }
    if (!ended && (argument === "--stream" || argument === "--stream-errors" || argument === "--seq")) {
      if (argument === "--seq") options.sequence = true;
      else { options.stream = true; options.streamErrors ||= argument === "--stream-errors"; }
      continue;
    }
    if (!ended && argument === "--indent") {
      const value = Number.parseInt(operand(), 10) || 0;
      if (value < -1 || value > 7) throw new JqError("--indent takes a number between -1 and 7", 2);
      options.format.indent = value === -1 ? "\t" : " ".repeat(value);
      options.format.pretty = true;
      continue;
    }
    if (!ended && argument === "--tab") { options.format.indent = "\t"; options.format.pretty = true; continue; }
    if (!ended && argument === "--raw-output0") { options.rawOutput0 = true; options.raw = true; continue; }
    if (!ended && argument === "--unbuffered") { options.unbuffered = true; continue; }
    const flagStart = argument[1] ?? "";
    const positionalOperand = (positionalMode !== undefined || (options.source === undefined && options.programFile === undefined)) && flagStart !== "-" && !(flagStart >= "a" && flagStart <= "z") && !(flagStart >= "A" && flagStart <= "Z");
    if (!ended && argument.startsWith("-") && argument !== "-" && !positionalOperand) {
      const flags = Object.hasOwn(JQ_LONG_FLAGS, argument) ? JQ_LONG_FLAGS[argument]! : argument.startsWith("--") ? "" : argument.slice(1);
      if (!flags || [...flags].some(flag => !"rRjcSsneaCMVhf".includes(flag))) throw new JqError(`unsupported option ${argument}`, 2);
      for (const flag of flags) {
        if (flag === "V") { options.version = true; return options; }
        else if (flag === "h") { options.help = true; return options; }
        else if (flag === "r") options.raw = true;
        else if (flag === "R") options.rawInput = true;
        else if (flag === "j") { options.joinOutput = true; options.raw = true; }
        else if (flag === "c") { options.format.indent = ""; options.format.pretty = false; }
        else if (flag === "a") options.format.ascii = true;
        else if (flag === "C") options.format.color = true;
        else if (flag === "M") options.monochrome = true;
        else if (flag === "S") options.sortKeys = true;
        else if (flag === "s") options.slurp = true;
        else if (flag === "n") options.nullInput = true;
        else if (flag === "f") fromFile = true;
        else options.exitStatus = true;
      }
      continue;
    }
    if (options.source === undefined && options.programFile === undefined) options.source = argument;
    else if (positionalMode !== undefined) {
      budget.text(argument);
      let value: Json;
      try { value = positionalMode === "--args" ? argument : parseJson(argument, budget); }
      catch (error) { if (error instanceof JqLimitError) throw error; throw new JqError("invalid JSON text passed to --jsonargs", 2); }
      if (typeof value === "string" && !wellFormed(value)) throw new JqError("arguments must contain well-formed Unicode", 2);
      variableBytes += budget.value(value) + (positional.length ? 1 : 2);
      if (variableBytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      positional.push(value);
    }
    else options.files.push(argument);
  }
  options.format.color &&= !options.monochrome;
  if (positional.length) budget.value(positional);
  if (fromFile) {
    if (options.source === undefined) throw new JqError("-f requires a program file", 2);
    options.programFile = options.source;
    options.source = undefined;
  } else options.source ??= ".";
  options.variables.set("ARGS", copyObject({ positional, named: named ?? object() }));
  return options;
}
async function argumentsForAsync(context: CommandContext, budget: Budget): Promise<Options> {
  const args = context.args;
  budget.collection(args.length);
  let argumentBytes = 0;
  for (const argument of args) {
    argumentBytes += utf8ByteLength(argument);
    if (argumentBytes > budget.limits.maxInputBytes) throw new JqLimitError("maxInputBytes");
  }
  const options: Options = { stream: false, streamErrors: false, sequence: false, raw: false, unbuffered: false, rawInput: false, joinOutput: false, rawOutput0: false, monochrome: false, format: { indent: "  ", ascii: false, color: false }, sortKeys: false, slurp: false, nullInput: false, exitStatus: false, source: undefined, programFile: undefined, files: [], moduleDirectories: [], variables: new Map() };
  const named = object();
  const positional: Json[] = [];
  let positionalMode: "--args" | "--jsonargs" | undefined;
  let ended = false;
  let fromFile = false;
  let variableBytes = 0;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    const operand = (): string => { const value = args[++index]; if (value === undefined) throw new JqError(`${argument} requires an operand`, 2); return value; };
    if (!ended && argument === "--") { ended = true; continue; }
    if (!ended && argument === "--build-configuration") { options.buildConfiguration = true; return options; }
    if (!ended && argument === "--run-tests") { options.runTests = args.slice(index + 1); return options; }
    if (!ended && (argument === "--args" || argument === "--jsonargs")) { positionalMode = argument; continue; }
    if (!ended && argument.startsWith("-L")) {
      options.moduleDirectories.push(argument === "-L" ? operand() : argument.slice(2));
      continue;
    }
    if (!ended && (argument === "--arg" || argument === "--argjson" || argument === "--rawfile" || argument === "--slurpfile")) {
      const name = operand(); const text = operand();
      budget.text(name); budget.text(text);
      if (argument === "--argjson" && options.variables.has(name)) continue;
      let value: Json;
      if (argument === "--rawfile" || argument === "--slurpfile") {
        if (!wellFormed(name)) throw new JqError("arguments must contain well-formed Unicode", 2);
        if (options.variables.has(name)) continue;
        try { value = await fileVariable(context, text, argument === "--rawfile", budget); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof JqError) || error instanceof JqLimitError) throw error;
          throw new JqError(`Bad JSON in ${argument} ${name} ${text}: ${error.message}`, 2);
        }
      } else {
        try { value = argument === "--arg" ? text : parseJson(text, budget); }
        catch (error) { if (error instanceof JqLimitError) throw error; throw new JqError("invalid JSON text passed to --argjson\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq", 2); }
      }
      if (!wellFormed(name) || (typeof value === "string" && !wellFormed(value))) throw new JqError("arguments must contain well-formed Unicode", 2);
      variableBytes += utf8ByteLength(name) + budget.value(value);
      if (variableBytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      if (!options.variables.has(name)) { options.variables.set(name, value); put(named, name, value); }
      continue;
    }
    if (!ended && (argument === "--stream" || argument === "--stream-errors" || argument === "--seq")) {
      if (argument === "--seq") options.sequence = true;
      else { options.stream = true; options.streamErrors ||= argument === "--stream-errors"; }
      continue;
    }
    if (!ended && argument === "--indent") {
      const value = Number.parseInt(operand(), 10) || 0;
      if (value < -1 || value > 7) throw new JqError("--indent takes a number between -1 and 7", 2);
      options.format.indent = value === -1 ? "\t" : " ".repeat(value);
      options.format.pretty = true;
      continue;
    }
    if (!ended && argument === "--tab") { options.format.indent = "\t"; options.format.pretty = true; continue; }
    if (!ended && argument === "--raw-output0") { options.rawOutput0 = true; options.raw = true; continue; }
    if (!ended && argument === "--unbuffered") { options.unbuffered = true; continue; }
    const long: Readonly<Record<string, string>> = JQ_LONG_FLAGS;
    const flagStart = argument[1] ?? "";
    // jq treats negative numbers and punctuation after '-' as operands.
    const positionalOperand = (positionalMode !== undefined || (options.source === undefined && options.programFile === undefined)) && flagStart !== "-" && !(flagStart >= "a" && flagStart <= "z") && !(flagStart >= "A" && flagStart <= "Z");
    if (!ended && argument.startsWith("-") && argument !== "-" && !positionalOperand) {
      const flags = Object.hasOwn(long, argument) ? long[argument]! : argument.startsWith("--") ? "" : argument.slice(1);
      if (!flags || [...flags].some(flag => !"rRjcSsneaCMVhf".includes(flag))) throw new JqError(`unsupported option ${argument}`, 2);
      for (const flag of flags) {
        if (flag === "V") { options.version = true; return options; }
        else if (flag === "h") { options.help = true; return options; }
        else if (flag === "r") options.raw = true;
        else if (flag === "R") options.rawInput = true;
        else if (flag === "j") { options.joinOutput = true; options.raw = true; }
        else if (flag === "c") { options.format.indent = ""; options.format.pretty = false; }
        else if (flag === "a") options.format.ascii = true;
        else if (flag === "C") options.format.color = true;
        else if (flag === "M") options.monochrome = true;
        else if (flag === "S") options.sortKeys = true;
        else if (flag === "s") options.slurp = true;
        else if (flag === "n") options.nullInput = true;
        else if (flag === "f") fromFile = true;
        else options.exitStatus = true;
      }
      continue;
    }
    if (options.source === undefined && options.programFile === undefined) options.source = argument;
    else if (positionalMode !== undefined) {
      budget.text(argument);
      let value: Json;
      try { value = positionalMode === "--args" ? argument : parseJson(argument, budget); }
      catch (error) { if (error instanceof JqLimitError) throw error; throw new JqError("invalid JSON text passed to --jsonargs", 2); }
      if (typeof value === "string" && !wellFormed(value)) throw new JqError("arguments must contain well-formed Unicode", 2);
      variableBytes += budget.value(value) + (positional.length ? 1 : 2);
      if (variableBytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      positional.push(value);
    }
    else options.files.push(argument);
  }
  options.format.color &&= !options.monochrome;
  if (positional.length) budget.value(positional);
  options.variables.set("ARGS", copyObject({ positional, named }));
  if (fromFile) {
    if (options.source === undefined) throw new JqError("-f requires a program file", 2);
    options.programFile = options.source;
    options.source = undefined;
  } else options.source ??= ".";
  return options;
}
async function readProgram(context: CommandContext, path: string, limits: JqLimits): Promise<string> {
  const absolute = pathOf(context, path);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of readBytes(readFuseFileStream(context.fs, absolute, { signal: context.signal }), context.signal)) {
    size += chunk.byteLength;
    context.inputBudget?.check(size);
    if (size > limits.maxSourceBytes) throw new JqLimitError("maxSourceBytes");
    if (chunk.byteLength) chunks.push(new Uint8Array(chunk));
  }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(concatBytes(chunks)); }
  catch { throw new JqError("program file is not valid UTF-8", 3); }
}
export type FilterInput = (source: ByteSource) => Promise<ByteSource>;

function skipShebang(source: string): string {
  // Match jq's three-line shell preamble without interpreting any shell text.
  if (!source.startsWith("#!")) return source;
  let newline = source.indexOf("\n");
  if (newline === -1 || source[newline + 1] !== "#") return source;
  newline = source.indexOf("\n", newline + 1);
  if (newline === -1 || newline + 1 === source.length || source[newline + 1] === "#" || source[newline + 1] === "\0"
    || source[newline - 1] !== "\\" || source[newline - 2] === "\\") return source;
  newline = source.indexOf("\n", newline + 1);
  return newline === -1 ? source : source.slice(newline + 1);
}

async function compileProgram(context: CommandContext, options: Options, source: string, budget: Budget): Promise<Ast> {
  if (!context.env.HOME && !["import", "include", "module"].some(keyword => source.includes(keyword))) {
    return parse(options.programFile === undefined ? source : skipShebang(source), options.variables, budget);
  }
  let sourceBytes = utf8ByteLength(source);
  const active = new Set<string>();
  const sources = new Map<string, string>();
  const completed = new Map<string, { ast: Ast; definitions: Map<string, Ast>; height: number }>();
  const home = context.env.HOME;
  // There is no host executable: system libraries and $ORIGIN use virtual paths.
  const directories = options.moduleDirectories.length ? options.moduleDirectories.map(directory => resolvePath(context.cwd, directory))
    : [...(home ? [joinPath(home, ".jq")] : []), "/usr/lib/jq", "/usr/lib"];
  const read = async (path: string): Promise<string> => {
    const cached = sources.get(path);
    if (cached !== undefined) return cached;
    const contents = await readProgram(context, path, { ...budget.limits, maxSourceBytes: budget.limits.maxSourceBytes - sourceBytes });
    sourceBytes += utf8ByteLength(contents);
    sources.set(path, contents);
    return contents;
  };
  const load = async (name: string, data: boolean, search: Json | undefined, origin: string, metadata = false): Promise<{ path: string; contents: string }> => {
    const parts = name.split("/");
    if (parts.some((part, index) => !part || part === "." || part === ".." || part.includes("\0") || part.includes("\\") || part === parts[index - 1])) throw new JqError("invalid module path", 3);
    const prefix = search === undefined ? (metadata ? [] : ["."]) : Array.isArray(search) ? search : [search];
    budget.collection(prefix.length + directories.length);
    for (const directory of [...prefix, ...directories]) {
      await budget.tick();
      if (directory === null || directory === "") break;
      if (typeof directory !== "string") continue;
      let expanded = directory;
      if (directory.startsWith("~/")) {
        if (!home) continue;
        expanded = joinPath(home, directory.slice(2));
      } else if (directory.startsWith("$ORIGIN/")) expanded = joinPath("/usr/bin", directory.slice(8));
      const root = resolvePath(origin, expanded);
      const suffix = data ? ".json" : ".jq";
      for (const relative of [`${name}${suffix}`, `${name}/jq/main${suffix}`, `${name}/${parts.at(-1)!}${suffix}`]) {
        await budget.tick();
        const path = joinPath(root, relative);
        try { return { path, contents: await read(path) }; }
        catch (error) {
          context.signal.throwIfAborted();
          if (error instanceof FsError && (error.code === "ENOENT" || error.code === "ENOTDIR")) continue;
          throw error;
        }
      }
    }
    throw new JqError(`module not found: ${name}`, metadata ? 5 : 3);
  };
  budget.readModuleMetadata = async name => moduleMetadata((await load(name, false, undefined, context.cwd, true)).contents, budget);
  const compile = async (text: string, depth: number, module: boolean, origin: string, definitions = new Map<string, Ast>()): Promise<{ ast: Ast; definitions: Map<string, Ast>; height: number }> => {
    await budget.tick();
    if (sourceBytes > budget.limits.maxSourceBytes) throw new JqLimitError("maxSourceBytes");
    if (depth > budget.limits.maxAstDepth) throw new JqLimitError("maxAstDepth");
    const program = moduleProgram(text, budget);
    const variables = new Map(options.variables);
    let height = 1;
    for (const entry of program.imports) {
      const { path, contents } = await load(entry.name, entry.data === true, entry.metadata?.search, origin);
      if (entry.data) {
        const values: Json[] = [];
        let bytes = 2;
        const location = budget.inputLocation;
        try {
          for await (const value of jsonValues(toByteSource(contents), budget)) {
            budget.collection(values.length + 1);
            bytes += budget.value(value) + (values.length ? 1 : 0);
            if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
            values.push(value);
          }
        } catch (error) {
          if (error instanceof JqError && !(error instanceof JqLimitError)) throw new JqError(`error loading data file ${path}: ${error.message}`, 3);
          throw error;
        } finally { budget.inputLocation = location; }
        variables.set(entry.alias!, values);
        variables.set(`${entry.alias!}::${entry.alias!}`, values);
        continue;
      }
      if (active.has(path)) throw new JqError(`module dependency cycle: ${entry.name}`, 3);
      // Modules start with invocation variables and their own lexical imports;
      // the caller's alias and definitions do not affect their compilation.
      let loaded = completed.get(path);
      if (loaded === undefined) {
        active.add(path);
        try { loaded = await compile(contents, depth + 1, true, dirname(path)); }
        finally { active.delete(path); }
        completed.set(path, loaded);
      }
      if (depth + loaded.height > budget.limits.maxAstDepth) throw new JqLimitError("maxAstDepth");
      height = Math.max(height, loaded.height + 1);
      for (const [name, body] of loaded.definitions) {
        definitions.set(entry.alias === undefined ? name : `${entry.alias}::${name}`, body);
        budget.collection(definitions.size);
      }
    }
    // Top-level data bindings belong to this invocation; module definitions
    // capture their own data as literals in the parser.
    if (!module) for (const [name, value] of variables) options.variables.set(name, value);
    return { ast: parse(program.source, variables, budget, definitions, module), definitions, height };
  };
  let definitions = new Map<string, Ast>();
  if (home) {
    const path = pathOf(context, joinPath(home, ".jq"));
    let startup: string | undefined;
    try { startup = await read(path); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || !["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) throw error;
    }
    if (startup !== undefined) {
      active.add(path);
      try { definitions = (await compile(startup, 1, true, dirname(path))).definitions; }
      finally { active.delete(path); }
    }
  }
  return (await compile(options.programFile === undefined ? source : skipShebang(source), 1, false, options.programFile === undefined ? context.cwd : dirname(pathOf(context, options.programFile)), definitions)).ast;
}

type FileInputErrorHandler = (file: string, error: FsError) => Promise<void>;

async function* readInputFile(
  context: CommandContext,
  file: string,
  open: () => ByteSource | Promise<ByteSource>,
  onFileError?: FileInputErrorHandler,
): ByteSource {
  try {
    let size = 0;
    for await (const chunk of readBytes(await open(), context.signal)) {
      size += chunk.byteLength;
      context.inputBudget?.check(size);
      yield chunk;
    }
  } catch (error) {
    context.signal.throwIfAborted();
    if (!onFileError || !(error instanceof FsError) || error.code === "EPIPE") throw error;
    await onFileError(file, error);
  }
}

async function* inputSources(context: CommandContext, options: Pick<Options, "files">, budget: Budget, convert?: FilterInput, onFileError?: FileInputErrorHandler): AsyncGenerator<ByteSource> {
  const files = options.files.length ? options.files : ["-"];
  let usedStdin = false;
  for (const file of files) {
    let source: ByteSource;
    let inputError: FsError | undefined;
    if (file === "-") {
      if (usedStdin) continue;
      usedStdin = true;
      source = context.stdin;
    }
    else {
      source = readInputFile(context, file, async () => {
        const absolute = pathOf(context, file);
        const remaining = budget.limits.maxInputBytes - budget.inputBytes;
        await budget.tick();
        return readFuseFileStream(context.fs, absolute, { signal: context.signal, chunkSize: Math.max(1, Math.min(65536, remaining)) });
      }, convert && onFileError ? async (_file, error) => {
        // A failed read must abort conversion, not look like an empty document.
        inputError = error;
        throw error;
      } : onFileError);
    }
    budget.inputLocation = { name: file === "-" ? "<stdin>" : file, line: 0, complete: false };
    try { if (convert) source = await convert(source); }
    catch (error) {
      if (!inputError || error !== inputError || !onFileError) throw error;
      await onFileError(file, inputError);
      continue;
    }
    yield source;
  }
}
async function fileVariable(context: CommandContext, path: string, raw: boolean, budget: Budget): Promise<Json> {
  const previousLocation = budget.inputLocation;
  try {
    // Resolve first so a literal '-' remains a file, never the command's stdin.
    const sources = inputSources(context, { files: [pathOf(context, path)] }, budget);
    if (raw) {
      for await (const value of rawValues(sources, budget, true)) return value;
      return "";
    }
    const values: Json[] = [];
    let bytes = 2;
    for await (const source of sources) {
      for await (const value of jsonValues(source, budget)) {
        budget.collection(values.length + 1);
        bytes += budget.value(value) + (values.length ? 1 : 0);
        if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        values.push(value);
      }
    }
    budget.value(values);
    return values;
  } finally {
    budget.inputLocation = previousLocation;
  }
}
function inputs(
  context: CommandContext,
  options: Options,
  budget: Budget,
  onFileError: FileInputErrorHandler,
  convert?: FilterInput,
  onValue?: (value: Json) => Promise<void> | void,
  onChunkEnd?: () => Promise<void> | void,
  hasPendingDiagnostics?: () => boolean,
  retainValues?: boolean,
): AsyncGenerator<Json> {
  if (options.rawInput) {
    return rawValues(inputSources(context, options, budget, convert, onFileError), budget, options.slurp);
  }
  let source: ByteSource | undefined;
  if (!options.files.length && !convert) {
    budget.inputLocation = { name: "<stdin>", line: 0, complete: false };
    source = context.stdin;
  }
  if (source === undefined) {
    async function* joined(): ByteSource {
      for await (const s of inputSources(context, options, budget, convert, onFileError)) yield* readBytes(s, context.signal);
    }
    source = joined();
  }
  return jsonValues(source, budget, {
    stream: options.stream, streamErrors: options.streamErrors, sequence: options.sequence, slurp: options.slurp,
    ...(onValue ? { onValue } : {}),
    ...(retainValues ? { retainValues } : {}),
    ...(onChunkEnd ? { onChunkEnd } : {}),
    ...(hasPendingDiagnostics ? { hasPendingDiagnostics } : {}),
    warning: async message => {
      const bytes = utf8ByteLength(message) + 5;
      budget.outputBytes += bytes;
      if (budget.outputBytes > budget.limits.maxOutputBytes) throw new JqLimitError("maxOutputBytes");
      await writeDiagnostic(context.stderr, `jq: ${message}\n`, context.signal);
    },
  });
}
async function runTests(context: CommandContext, options: Options, budget: Budget, write: (text: string) => Promise<void>): Promise<{ exitCode: number }> {
  let skip = 0;
  let take = Infinity;
  let file: string | undefined;
  const args = options.runTests!;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--skip" || arg === "--take") {
      const operand = args[++i];
      const count = Number(operand);
      if (!operand?.trim() || !Number.isSafeInteger(count) || count < 0) throw new JqError(`${arg} requires a nonnegative integer`, 2);
      if (arg === "--skip") skip = count;
      else take = count;
    } else file = arg;
  }
  // jq test mode ignores earlier input/output flags and command-line bindings.
  // Keep module search paths, but isolate each program's imported variables.
  options.programFile = undefined;
  const lines = rawValues(inputSources(context, { files: file === undefined ? [] : [pathOf(context, file)] }, budget), budget, false);
  let lineNumber = 0;
  const nextLine = async (): Promise<string | undefined> => {
    let next: IteratorResult<string>;
    try { next = await lines.next(); }
    catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof FsError && error.code !== "EPIPE") throw new JqError(error.message, 1);
      throw error;
    }
    if (next.done) return undefined;
    lineNumber++;
    return next.value.endsWith("\r") ? next.value.slice(0, -1) : next.value;
  };
  const separator = (line: string): boolean => !line.trim() || line.trimStart().startsWith("#");
  const drain = async (): Promise<void> => {
    for (let line = await nextLine(); line !== undefined && line.trim(); line = await nextLine()) { /* next case */ }
  };
  const format = (value: Json): Promise<string> => stringify(value, budget, { indent: "", ascii: false, color: false }, budget.limits.maxOutputBytes - budget.outputBytes, "maxOutputBytes");
  let tests = 0, passed = 0, malformed = 0, skipped = 0;
  let mustFail = false, checkMessage = false;
  try {
    for (let source = await nextLine(); source !== undefined; source = await nextLine()) {
      await budget.tick();
      if (separator(source)) continue;
      if (source === "%%FAIL" || source === "%%FAIL IGNORE MSG") {
        mustFail = true;
        checkMessage = source === "%%FAIL";
        continue;
      }
      if (skipped < skip) {
        await drain();
        skipped++;
        mustFail = checkMessage = false;
        continue;
      }
      if (skip) { await write(`Skipped ${skip} tests\n`); skip = 0; }
      if (tests === take) {
        await write(`Hit the number of tests limit (${take}), breaking\n`);
        break;
      }
      tests++;
      await write(`Test #${tests + skipped}: '${source}' at line number ${lineNumber}\n`);
      options.variables = new Map([["JQ_BUILD_CONFIGURATION", JQ_BUILD_CONFIGURATION]]);
      let ast: Ast | undefined;
      let compileError: string | undefined;
      try { ast = await compileProgram(context, options, source, budget); }
      catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof JqError) || error instanceof JqLimitError) throw error;
        compileError = `jq: ${error.message.split("\n")[0]}`;
      }
      if (mustFail) {
        const expected = await nextLine();
        if (expected === undefined || ast || (checkMessage && expected !== compileError)) {
          malformed++;
          await write(ast ? `*** Test program compiled that should not have at line ${lineNumber}: ${source}\n`
            : `*** Erroneous test program failed with wrong message (${compileError}) at line ${lineNumber}: ${source}\n`);
        } else passed++;
        mustFail = checkMessage = false;
        continue;
      }
      if (!ast) {
        malformed++;
        await write(`*** Test program failed to compile at line ${lineNumber}: ${source}\n`);
        await drain();
        continue;
      }
      const inputLine = await nextLine();
      if (inputLine === undefined) {
        malformed++;
        await write(`*** Missing input at line ${lineNumber}: ${source}\n`);
        break;
      }
      let input: Json;
      try { input = parseJson(inputLine, budget); }
      catch (error) {
        if (!(error instanceof JqError) || error instanceof JqLimitError) throw error;
        malformed++;
        await write(`*** Input is invalid on line ${lineNumber}: ${inputLine}\n`);
        await drain();
        continue;
      }
      const interpreter = new Interpreter(budget, options.variables, undefined, context.env);
      const results = interpreter.run(ast, input);
      const nextResult = async (): Promise<IteratorResult<Json>> => {
        try {
          const result = await results.next();
          if (!result.done) {
            budget.value(result.value);
            if (++budget.results > budget.limits.maxResults) throw new JqLimitError("maxResults");
          }
          return result;
        } catch (error) {
          context.signal.throwIfAborted();
          // The reference runner treats an evaluation error as end of results.
          if (error instanceof JqHalt || (error instanceof JqError && !(error instanceof JqLimitError))) return { done: true, value: undefined };
          throw error;
        }
      };
      let pass = true;
      try {
        for (let line = await nextLine(); line !== undefined && !separator(line); line = await nextLine()) {
          let expected: Json;
          try { expected = parseJson(line, budget); }
          catch (error) {
            if (!(error instanceof JqError) || error instanceof JqLimitError) throw error;
            malformed++;
            pass = false;
            await write(`*** Expected result is invalid on line ${lineNumber}: ${line}\n`);
            continue;
          }
          const actual = await nextResult();
          if (actual.done) {
            pass = false;
            await write(`*** Insufficient results for test at line number ${lineNumber}: ${source}\n`);
            await drain();
            break;
          }
          if (!equal(expected, actual.value, budget)) {
            pass = false;
            await write(`*** Expected ${await format(expected)}, but got ${await format(actual.value)} for test at line number ${lineNumber}: ${source}\n`);
          }
        }
        if (pass) {
          const extra = await nextResult();
          if (!extra.done) {
            pass = false;
            await write(`*** Superfluous result: ${await format(extra.value)} for test at line number ${lineNumber}, ${source}\n`);
          }
        }
        if (pass) passed++;
      } finally {
        try { await results.return(undefined); }
        finally { interpreter.releaseScratch(); }
      }
    }
    await write(`${passed} of ${tests} tests passed (${malformed} malformed, ${skipped} skipped)\n`);
    if (skipped < skip) {
      await write("WARN: skipped past the end of file, exiting with status 2\n");
      return { exitCode: 2 };
    }
    return { exitCode: passed === tests ? 0 : 1 };
  } finally { await lines.return(undefined); }
}
function runtimeDiagnostic(location: InputLocation, message: string): string {
  const place = location.name === null ? "<unknown>" : `${escapeText(location.name, "diagnostic")}:${location.line}`;
  return `jq: error (at ${place}): ${message}\n`;
}
export async function executeJq(context: CommandContext, limits: JqLimits, convert?: FilterInput): Promise<{ exitCode: number }> {
  const budget = new Budget(limits, context.signal);
  context.signal.throwIfAborted();
  const diagnostics: { location: InputLocation; message: string; bytes: number }[] = [];
  let fileInputFailed = false;
  const onFileError: FileInputErrorHandler = async (file, error) => {
    fileInputFailed = true;
    const description = new FsError(error.code).message.slice(error.code.length + 2);
    const message = `jq: error: Could not open file ${escapeText(file, "diagnostic")}: ${description[0]!.toUpperCase()}${description.slice(1)}\n`;
    budget.outputBytes += utf8ByteLength(message);
    if (budget.outputBytes > limits.maxOutputBytes) throw new JqLimitError("maxOutputBytes");
    await budget.writeDiagnostic!(message);
  };
  let diagnosticWriteFailed = false;
  let stdoutWriteFailed = false;
  let outBuf: Uint8Array | null = null;
  let usingSharedOutBuf = false;
  let outPos = 0;
  const releaseOutBuf = (): void => {
    if (usingSharedOutBuf) {
      outBuf!.fill(0, 0, outPos);
      usingSharedOutBuf = false;
      sharedJqOutBufInUse = false;
      outBuf = null;
    }
  };
  const flushStdout = (): Promise<void> | void => {
    if (outPos > 0 && outBuf) {
      // Sinks may retain admitted bytes after write settles; the staging slab is reusable.
      const slice = new Uint8Array(outBuf.subarray(0, outPos));
      outBuf.fill(0, 0, outPos);
      outPos = 0;
      try {
        const pending = writeBytes(context.stdout, slice, context.signal);
        if (isSyncResolved(pending)) return;
        return pending.catch(error => { stdoutWriteFailed = true; throw error; });
      } catch (error) { stdoutWriteFailed = true; throw error; }
    }
  };
  const flush = async (force = false): Promise<void> => {
    if (outPos > 0) {
      const p = flushStdout();
      if (p) await p;
    }
    if (!diagnostics.length) return;
    let written = 0;
    try {
      while (written < diagnostics.length && (force || diagnostics[written]!.location.complete)) {
        const { location, message, bytes } = diagnostics[written++]!;
        const text = runtimeDiagnostic(location, message);
        // Deferred locations can gain line-number digits after admission.
        const additionalBytes = utf8ByteLength(text) - bytes;
        if (additionalBytes > limits.maxOutputBytes - budget.outputBytes) {
          diagnostics.length = 0;
          throw new JqLimitError("maxOutputBytes");
        }
        budget.outputBytes += additionalBytes;
        try { await writeBytes(context.stderr, bytesFrom(text), context.signal); }
        catch (error) { diagnosticWriteFailed = true; throw error; }
      }
    } finally {
      diagnostics.splice(0, written);
    }
  };
  budget.writeDiagnostic = async text => {
    await flush();
    try { await writeBytes(context.stderr, bytesFrom(text), context.signal); }
    catch (error) { diagnosticWriteFailed = true; throw error; }
  };
  try {
    const optionsOrPromise = argumentsFor(context, budget);
    const options = optionsOrPromise instanceof Promise ? await optionsOrPromise : optionsOrPromise;
    const writeOutput = async (text: string): Promise<void> => {
      const chunkBuf = bytesFrom(text);
      if (chunkBuf.byteLength > limits.maxOutputBytes - budget.outputBytes) throw new JqLimitError("maxOutputBytes");
      budget.outputBytes += chunkBuf.byteLength;
      try { await writeBytes(context.stdout, chunkBuf, context.signal); }
      catch (error) { stdoutWriteFailed = true; throw error; }
    };
    if (options.version || options.help || options.buildConfiguration) {
      await writeOutput(options.version ? "jq-1.7.1\n" : options.help ? JQ_HELP : `${JQ_BUILD_CONFIGURATION}\n`);
      return { exitCode: 0 };
    }
    if (options.runTests) return await runTests(context, options, budget, writeOutput);
    if (options.format.color) {
      const colors = colorsFor(context.env.JQ_COLORS ?? "");
      if (colors) options.format.color = colors;
      else {
        const message = "Failed to set $JQ_COLORS\n";
        budget.outputBytes += message.length;
        if (budget.outputBytes > limits.maxOutputBytes) throw new JqLimitError("maxOutputBytes");
        await budget.writeDiagnostic(message);
      }
    }
    if (!options.variables.has("JQ_BUILD_CONFIGURATION")) options.variables.set("JQ_BUILD_CONFIGURATION", JQ_BUILD_CONFIGURATION);
    const source = options.programFile === undefined ? options.source! : await readProgram(context, options.programFile, limits);
    const ast = await compileProgram(context, options, source, budget);
    const sharedInput = budget.readsInput ? (async function* () {
      const source = inputs(context, options, budget, onFileError, convert, undefined, undefined, undefined, true);
      if (options.slurp && !options.rawInput) {
        const values: Json[] = [];
        let bytes = 2;
        for await (const value of source) {
          budget.collection(values.length + 1);
          bytes += budget.value(value) + (values.length ? 1 : 0);
          if (bytes > limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          values.push(value);
        }
        yield values;
      } else yield* source;
    })() : undefined;
    const interpreter = new Interpreter(budget, options.variables, undefined, context.env, sharedInput);
    let lastTruth: boolean | undefined;
    let status = 0;
    const suffix = options.rawOutput0 ? "\0" : options.joinOutput ? "" : "\n";
    const isPlainFormat = !options.format.ascii && !options.format.color && !options.sequence && !options.rawOutput0;
    const tryPublishSync = (result: Json): boolean => {
      if (options.unbuffered || !isPlainFormat || budget.needsYield()) return false;
      const rawString = options.raw && typeof result === "string";
      let text: string;
      if (rawString) text = result;
      else if (!options.sortKeys && (result === null || typeof result === "boolean" || isNumber(result))) {
        text = isNumber(result) ? numberText(result) : String(result);
        // One scalar fragment bounds synchronous formatting between yield checks.
        if (text.length > 32) return false;
      } else return false;
      const chunkLen = text.length + suffix.length;
      // Probe before charging: a declined publication is accounted by publishResult.
      if (chunkLen === 0 || outPos + chunkLen > OUT_BUF_SIZE) return false;
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) >= 0x80) return false;
      }
      // Keep the same limit precedence as the general publication path.
      budget.step();
      budget.value(result);
      if (++budget.results > limits.maxResults) throw new JqLimitError("maxResults");
      if (!rawString) {
        // Use the general formatter's admission and work charges, including
        // Decimal spelling, negative zero, and non-finite numbers.
        for (const fragment of jsonFragments(result, budget, options.format)) {
          if (fragment.bytes > Math.max(0, limits.maxOutputBytes - budget.outputBytes - suffix.length)) throw new JqLimitError("maxOutputBytes");
          text = renderJsonFragment(fragment, budget);
          budget.step();
        }
        budget.step(text.length);
      }
      if (chunkLen > limits.maxOutputBytes - budget.outputBytes) throw new JqLimitError("maxOutputBytes");
      if (!outBuf) {
        if (!sharedJqOutBufInUse) {
          sharedJqOutBufInUse = true;
          usingSharedOutBuf = true;
          outBuf = sharedJqOutBuf ??= new Uint8Array(OUT_BUF_SIZE);
        } else outBuf = new Uint8Array(OUT_BUF_SIZE);
      }
      budget.outputBytes += chunkLen;
      for (let i = 0; i < text.length; i++) outBuf[outPos++] = text.charCodeAt(i);
      for (let i = 0; i < suffix.length; i++) outBuf[outPos++] = suffix.charCodeAt(i);
      return true;
    };
    const publishResult = async (result: Json): Promise<void> => {
      await flushStdout();
      const pt = budget.tickSync();
      if (pt) await pt;
      budget.value(result);
      if (++budget.results > limits.maxResults) throw new JqLimitError("maxResults");
      const remaining = limits.maxOutputBytes - budget.outputBytes;
      const prefix = options.sequence && !(options.raw && typeof result === "string") ? "\x1e" : "";
      const output = options.sortKeys ? await sortObjectKeys(result, budget) : result;
      const rawString = options.raw && typeof output === "string";
      const format = rawString ? { ...options.format, color: false } : options.format;
      const text = rawString && !format.ascii ? output : await stringify(output, budget, format, Math.max(0, remaining - suffix.length - prefix.length), "maxOutputBytes");
      const chunkBuf = encodeOutput(text, prefix, suffix, remaining);
      budget.outputBytes += chunkBuf.byteLength;
      try { await writeBytes(context.stdout, chunkBuf, context.signal); }
      catch (error) { stdoutWriteFailed = true; throw error; }
    };
    const emitRemainingAsync = async (syncResults: Json[], startIdx: number, initialLast: Json | undefined): Promise<void> => {
      try {
        let invocationLast = initialLast;
        for (let idx = startIdx; idx < syncResults.length; idx++) {
          const r = syncResults[idx]!;
          await publishResult(r);
          invocationLast = r;
          status = options.exitStatus ? truth(r) ? 0 : 1 : 0;
        }
        if (status < 2 && invocationLast !== undefined) lastTruth = truth(invocationLast);
        if (diagnostics.length) await flush();
      } finally { interpreter.releaseScratch(); }
    };
    const emitSyncOrAsync = (input: Json): Promise<void> | void => {
      if (!diagnostics.length && !options.rawOutput0 && interpreter.run === DEFAULT_INTERPRETER_RUN) {
        const syncResults = interpreter.tryRunSync(ast, input);
        if (syncResults !== undefined) {
          status = options.exitStatus ? lastTruth === undefined ? 4 : lastTruth ? 0 : 1 : 0;
          let invocationLast: Json | undefined;
          let idx = 0;
          while (idx < syncResults.length) {
            const result = syncResults[idx]!;
            if (!tryPublishSync(result)) {
              return emitRemainingAsync(syncResults, idx, invocationLast);
            }
            invocationLast = result;
            status = options.exitStatus ? truth(result) ? 0 : 1 : 0;
            idx++;
          }
          if (status < 2 && invocationLast !== undefined) lastTruth = truth(invocationLast);
          interpreter.releaseScratch();
          return;
        }
      }
      return emit(input);
    };
    const emit = async (input: Json): Promise<void> => {
      if (diagnostics.length) await flush();
      status = options.exitStatus ? lastTruth === undefined ? 4 : lastTruth ? 0 : 1 : 0;
      let invocationLast: Json | undefined;
      const iterator = interpreter.run(ast, input);
      try {
        while (true) {
          let next: IteratorResult<Json>;
          try {
            next = await iterator.next();
            if (!next.done && options.rawOutput0 && !options.format.ascii && typeof next.value === "string") {
              await budget.tick(next.value.length);
              if (next.value.includes("\0")) throw new JqError("Cannot dump a string containing NUL with --raw-output0 option");
            }
          }
          catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof JqError) || error instanceof JqLimitError) throw error;
            const message = escapeText(error.message.slice(0, 1000), "diagnostic");
            const bytes = utf8ByteLength(runtimeDiagnostic(budget.inputLocation, message));
            if (bytes > limits.maxOutputBytes - budget.outputBytes) throw new JqLimitError("maxOutputBytes");
            budget.outputBytes += bytes;
            diagnostics.push({ location: budget.inputLocation, message, bytes });
            status = error.exitCode;
            break;
          }
          if (next.done) break;
          const result = next.value;
          if (!tryPublishSync(result)) await publishResult(result);
          // An asynchronous generator can do unbounded work on its next step.
          // Publish this result and respect its sink before asking for another.
          const pending = flushStdout();
          if (pending) await pending;
          invocationLast = result;
          status = options.exitStatus ? truth(result) ? 0 : 1 : 0;
        }
      } finally {
        try { await iterator.return(undefined); }
        finally { interpreter.releaseScratch(); }
      }
      if (status < 2 && invocationLast !== undefined) lastTruth = truth(invocationLast);
      if (diagnostics.length) await flush();
    };
    if (sharedInput) {
      try {
        if (options.nullInput) await emitSyncOrAsync(null);
        else for await (const value of sharedInput) {
          await emitSyncOrAsync(value);
          await flushStdout();
        }
      } finally {
        await sharedInput.return(undefined);
      }
    } else if (options.nullInput) {
      await emitSyncOrAsync(null);
      // Settle output before conversion can fail, cancel, or read more input.
      await flushStdout();
      // XML frontends still parse their documents when jq receives null.
      if (convert) for await (const value of inputs(context, options, budget, onFileError, convert)) budget.value(value);
    }
    else if (options.slurp && !options.rawInput) {
      const values: Json[] = [];
      let bytes = 2;
      const onSlurpValue = (value: Json): void => {
        budget.collection(values.length + 1);
        bytes += budget.value(value) + (values.length ? 1 : 0);
        if (bytes > limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        values.push(value);
      };
      for await (const value of inputs(context, options, budget, onFileError, convert, onSlurpValue, undefined, undefined, true)) {
        onSlurpValue(value);
      }
      budget.value(values);
      const pEmit = emitSyncOrAsync(values);
      if (pEmit) await pEmit;
    } else for await (const value of inputs(context, options, budget, onFileError, convert, emitSyncOrAsync, flushStdout, () => diagnostics.length > 0)) {
      const p = emitSyncOrAsync(value);
      if (p) await p;
      const pending = flushStdout();
      if (pending) await pending;
    }
    const pFlush = flushStdout();
    if (pFlush) await pFlush;
    await flush(true);
    options.variables.clear();
    options.files.length = 0;
    interpreter.releaseScratch();
    return { exitCode: fileInputFailed ? 2 : options.exitStatus && lastTruth === undefined && status === 0 ? 4 : status };
  } catch (error) {
    if (diagnosticWriteFailed) throw error;
    context.signal.throwIfAborted();
    if (stdoutWriteFailed) throw error;
    if (error instanceof JqHalt) {
      await flush(true);
      await writeBytes(context.stderr, bytesFrom(error.stderr), context.signal);
      return { exitCode: error.exitCode };
    }
    if (!(error instanceof JqError) && !(error instanceof FsError)) throw error;
    if (error instanceof FsError && error.code === "EPIPE") throw error;
    let failure = error;
    try { await flush(true); }
    catch (flushError) {
      if (!(flushError instanceof JqLimitError) || diagnosticWriteFailed) throw flushError;
      failure = flushError;
    }
    await writeDiagnostic(context.stderr, `jq: ${failure.message.slice(0, 1000)}\n`, context.signal);
    return { exitCode: failure instanceof JqError ? failure.exitCode : 2 };
  } finally {
    releaseOutBuf();
  }
}
export function createJqCommand(options: StructuredCommandsOptions = {}): CommandDefinition {
  const limits = resolveJqLimits(options.limits);
  const definition: CommandDefinition = { name: "jq", description: "Bounded, dependency-free JSON filter interpreter", execute: context => executeJq(context, limits) };
  builtInDirectContextExecutors.add(definition.execute);
  return definition;
}
import { isSyncResolved } from "safe-bash-contracts/runtime-control";
import { builtInDirectContextExecutors } from "safe-bash-io-engine/internal";

export { createJqCommand as jqCommand };
