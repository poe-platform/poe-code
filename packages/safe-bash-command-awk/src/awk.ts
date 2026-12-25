import { latin1Text } from "safe-bash-io-engine/byte-encoding";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { AwkDebugger, AwkDebugQuit } from "./awk-debug.js";
import { AwkInspection,type AwkInspectionOptions } from "./awk-inspection.js";
import { prettyAwk } from "./awk-pretty.js";
import { quoteAwk } from "./awk-quote.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkInclude,AwkParser,builtinArities,ordchrArities,decodeString } from "./awk-syntax.js";
import { getCommandArguments, readBytes, writeBytes, type CommandDefinition } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { Budget,ProgramError,bytes,command,readProgram,virtualPath,write,type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";

const EMPTY_ARGS: readonly string[] = Object.freeze([]);

function tryExecuteAwkFastSync(
  context: Parameters<CommandDefinition["execute"]>[0],
  options: TextProgramOptions,
): number | Promise<number> | undefined {
  if (
    context.args.length !== 3 ||
    !context.args[0]!.startsWith("-F") ||
    context.args[0]!.length <= 2 ||
    context.args[1]!.startsWith("-") ||
    context.args[2]!.startsWith("-") ||
    options.maxSteps !== undefined ||
    (options.maxRetainedBytes ?? Infinity) !== Infinity
  ) {
    return undefined;
  }
  const arg0 = context.args[0]!;
  const args = getCommandArguments(context);
  let separator: string;
  if (arg0 === "-F:") {
    separator = ":";
  } else {
    const rawSep = latin1Text(args.bytes(0)!.subarray(2));
    separator = rawSep.indexOf("\\") >= 0 ? decodeString(rawSep) : rawSep;
  }
  const source = latin1Text(args.bytes(1)!);
  if (source.includes("@")) return undefined;
  const budget = new Budget(context, options);
  const program = new AwkParser(source, builtinArities, undefined, budget).parse();
  const retention = new AwkRetention(Infinity, context.signal);
  return new AwkRuntime(program, context, budget, retention, [args.values[2]!], EMPTY_ARGS, separator, true, false, undefined).runSyncOrAsync();
}

export function awkCommand(options: TextProgramOptions = {}): CommandDefinition {
  return command("awk", async context => {
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    context.registerCleanup?.(() => fs.destroy());
    const work = Object.create(context, { fs: { value: fs } }) as typeof context;
    const programReleases: (() => void)[] = [];
    try {
      const fastRes = tryExecuteAwkFastSync(work, options);
      return fastRes !== undefined ? await fastRes : await executeAwkSlow(work, options, programReleases);
    } finally {
      for (const release of programReleases) release();
      await fs.destroy();
    }
  });
}

async function executeAwkSlow(
  context: Parameters<CommandDefinition["execute"]>[0],
  options: TextProgramOptions,
  programReleases: (() => void)[],
): Promise<number> {
  const budget = new Budget(context, options);
  const args = getCommandArguments(context);
  const programs: string[] = [];
  const assignments: string[] = [];
  let hasMain = false;
  let ordchr = false;
  let operandAssignments = true;
  let generatePot = false;
  const inspection: AwkInspectionOptions = {};
  let pretty: string | undefined;
  let debug: string | undefined;
  let hasProgramFile = false;
  let compatibility: "posix" | "traditional" | undefined;
  let lint: string | undefined;
  let bignum = false;
  let sourceBytes = 0;
  const append = (source: string) => {
    sourceBytes += source.length + (programs.length ? 1 : 0);
    if (sourceBytes > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
    programs.push(source);
  };
  const loadFile = async (file: string): Promise<string> => {
    const program = await readProgram(context, file);
    programReleases.push(program.release);
    return budget.check(program.text);
  };
  const load = async (file: string): Promise<string> => {
    budget.check(file);
    if (file === "-") {
      let source = "";
      for await (const chunk of readBytes(context.stdin, context.signal)) {
        budget.step(chunk.length);
        source = budget.check(source + latin1Text(chunk));
      }
      return source;
    }
    if (file.includes("/")) { budget.step(); return await loadFile(file); }
    const search = budget.check(context.env.AWKPATH || ".").split(":");
    let missing: unknown;
    for (const name of file.endsWith(".awk") ? [file] : [file, file + ".awk"]) {
      for (const directory of search) {
        budget.step(directory.length + 1);
        try { return await loadFile(directory ? directory + "/" + name : name); }
        catch (error) {
          if ((error as { code?: string }).code !== "ENOENT") throw error;
          missing = error;
        }
      }
    }
    throw missing;
  };
  let index = 0;
  for (; index < context.args.length; index++) {
    const argument = context.args[index]!;
    if (argument === "--help" || argument === "-h") {
      const help = "Usage: awk [options] 'program' [file ...]\n  -F, --field-separator FS  Set the field separator\n  -v NAME=value            Assign a variable\n  -f, --file FILE           Read the program from a file\n  -e, --source PROGRAM      Add program text\n  -P, --posix               Disable GNU language extensions\n  -c, --traditional         Use traditional compatibility mode\n  -L, --lint[=MODE]         Diagnose extensions and uninitialized reads\n  -M, --bignum              Warn: this build has no MPFR support\n  -V, --version             Show implementation capabilities\n  -p, --profile[=FILE]      Save annotated execution counts\n  -D, --debug=FILE          Read batch debugger commands from the VFS\n  -h, --help                Show this help\n";
      if (help.length > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
      return write(context, help).then(() => 0);
    }
    if (argument === "--version" || argument === "-V") {
      return write(context, budget.check("Safe Bash awk (portable AWK interpreter; binary64, no MPFR)\n")).then(() => 0);
    }
    if (argument === "--posix" || argument === "-P") { compatibility = "posix"; continue; }
    if (argument === "--traditional" || argument === "-c") { compatibility ??= "traditional"; continue; }
    if (argument === "--bignum" || argument === "-M") { bignum = true; continue; }
    if (argument === "--") { index++; break; }
    if (argument === "-" || !argument.startsWith("-")) break;
    if (argument === "--characters-as-bytes" || argument === "-b") { budget.regexByteMode = true; continue; }
    if (argument === "--gen-pot" || argument === "-g") { generatePot = true; continue; }
    const equals = argument.indexOf("=");
    const option = argument.startsWith("--") ? argument.slice(0, equals < 0 ? undefined : equals) : `-${argument[1]}`;
    if (option === "--lint" || option === "-L") {
      lint = argument.startsWith("--") ? equals < 0 ? "all" : argument.slice(equals + 1) : argument.slice(2) || "all";
      if (!["all", "fatal", "invalid", "no-ext"].includes(lint)) throw new ProgramError(`invalid lint mode '${lint}'`);
      continue;
    }
    if (argument === "-I" || argument === "--trace") { inspection.trace = true; continue; }
    if (["-d", "--dump-variables", "-p", "--profile", "-o", "--pretty-print", "-D", "--debug"].includes(option)) {
      const destination = argument.startsWith("--") ? equals < 0 ? undefined : argument.slice(equals + 1) : argument.length > 2 ? argument.slice(2) : undefined;
      if (option === "-d" || option === "--dump-variables") inspection.dump = destination ?? "awkvars.out";
      else if (option === "-p" || option === "--profile") inspection.profile = destination ?? "awkprof.out";
      else if (option === "-o" || option === "--pretty-print") pretty = destination ?? "awkprof.out";
      else {
        if (!destination) throw new ProgramError("debugging requires an explicit VFS command file; interactive debugging is unavailable");
        debug = destination;
      }
      continue;
    }
    const flag = option === "--field-separator" ? "F" : option === "--assign" ? "v" : option === "--file" ? "f" : option === "--source" ? "e" : option === "--exec" ? "E" : option === "--include" ? "i" : option === "--load" ? "l" : option.startsWith("--") ? undefined : argument[1];
    if (flag !== "F" && flag !== "v" && flag !== "f" && flag !== "e" && flag !== "E" && flag !== "i" && flag !== "l") throw new ProgramError(`unsupported awk option '${argument}'`);
    const offset = argument.startsWith("--") ? equals < 0 ? undefined : equals + 1 : argument.length > 2 ? 2 : undefined;
    if (offset === undefined) index++;
    if (index >= context.args.length) throw new ProgramError(`${option} requires an argument`);
    // Option prefixes are ASCII; only program text and assignment values use
    // the interpreter's byte strings. File and extension names stay textual.
    const value = flag === "F" || flag === "v" || flag === "e"
      ? latin1Text(args.bytes(index)!.subarray(offset ?? 0))
      : context.args[index]!.slice(offset ?? 0);
    if (flag === "l") {
      const name = value.slice(value.lastIndexOf("/") + 1);
      if (name !== "ordchr" && name !== "ordchr.so") throw new ProgramError(`unsupported awk extension '${value}'`);
      ordchr = true;
    }
    if (flag === "F") assignments.push(`FS=${value}`);
    if (flag === "v") {
      if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(value)) throw new ProgramError("-v requires a NAME=value assignment");
      assignments.push(value);
    }
    if (flag === "f" || flag === "E" || flag === "i") {
      try { append(await load(value)); }
      catch (error) {
        if ((error as { code?: string }).code !== "ENOENT") throw error;
        throw new ProgramError("fatal: cannot open source file `" + value + "' for reading: No such file or directory");
      }
    }
    if (flag === "f" || flag === "E") hasProgramFile = true;
    if (flag === "e") append(value);
    if (flag === "f" || flag === "e" || flag === "E") hasMain = true;
    if (flag === "E") { operandAssignments = false; index++; break; }
  }
  if (!hasMain) {
    const program = args.bytes(index++);
    if (program === undefined) throw new ProgramError("missing awk program");
    append(latin1Text(program));
  }
  if (programs.length > 1) {
    const release = context.memoryBudget?.reserve(2 * sourceBytes);
    if (release) programReleases.push(release);
  }
  const source = programs.length === 1 ? programs[0]! : programs.join("\n");
  const arities = ordchr ? ordchrArities : builtinArities;
  const includes = new Map<string, string>();
  const syntax = { ...(compatibility ? { compatibility } : {}), lint: lint === "all" || lint === "fatal", locations: debug !== undefined };
  let parser = new AwkParser(source, arities, includes, budget, syntax);
  let program;

  while (true) {
    try { program = parser.parse(); break; }
    catch (error) {
      if (!(error instanceof AwkInclude)) throw error;
      const included = await load(error.path);
      sourceBytes += included.length;
      if (sourceBytes > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
      includes.set(error.path, included);
      parser = new AwkParser(source, arities, includes, budget, syntax);
    }
  }
  ordchr ||= program.ordchr === true;
  for (const warning of parser.warnings) {
    if (lint === "fatal") throw new ProgramError(warning);
    await writeBytes(context.stderr, bytes(budget.check(`awk: warning: ${warning}\n`)), context.signal);
  }
  if (bignum) await writeBytes(context.stderr, bytes(budget.check("awk: warning: MPFR support is unavailable; --bignum ignored\n")), context.signal);
  let debuggerSession: AwkDebugger | undefined;
  if (debug !== undefined) {
    if (!hasProgramFile) throw new ProgramError("debugging requires a program supplied with -f");
    debuggerSession = new AwkDebugger(context, budget, source, await loadFile(debug), program.locations!);
    if (!await debuggerSession.resume(new Map())) return 0;
  }
  if (pretty !== undefined) {
    const output = prettyAwk(program, budget);
    const destination = virtualPath(context, pretty);
    await writeFileOutput(context, bytes(output), chunk => writeFuseFile(context.fs, destination, chunk, { signal: context.signal }));
    if (inspection.profile === undefined) return 0;
  }
  if (generatePot) {
    let output = "";
    for (const message of parser!.messages) {
      const quoted = quoteAwk(message, budget);
      const entry = `msgid ${quoted}\nmsgstr ""\n\n`;
      if (output.length + entry.length > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
      output += entry;
    }
    await write(context, output);
    return 0;
  }
  if (lint !== undefined) inspection.lint = lint;
  const hasInspection = lint !== undefined || inspection.trace !== undefined || inspection.dump !== undefined || inspection.profile !== undefined || debuggerSession !== undefined;
  const observer = hasInspection ? new AwkInspection(context, budget, inspection, program, debuggerSession) : undefined;
  const remainingArgs = index >= context.args.length ? EMPTY_ARGS : args.values.slice(index);
  try {
    return await new AwkRuntime(program, context, budget, new AwkRetention(options.maxRetainedBytes ?? Infinity, context.signal), remainingArgs, assignments, undefined, operandAssignments, ordchr, observer).runSyncOrAsync();
  } catch (error) {
    if (error instanceof AwkDebugQuit) return 0;
    throw error;
  }
}
