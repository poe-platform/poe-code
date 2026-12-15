import { scopeFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { AwkInspection,type AwkInspectionOptions } from "./awk-inspection.js";
import { prettyAwk } from "./awk-pretty.js";
import { quoteAwk } from "./awk-quote.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkInclude,AwkParser,builtinArities,decodeString } from "./awk-syntax.js";
import type { CommandDefinition } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { Budget,ProgramError,byteString,bytes,command,readProgram,virtualPath,write,type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";

const ordchrArities = Object.freeze({ ...builtinArities, ord: [1, 1] as const, chr: [1, 1] as const });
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
  let separator: string;
  if (arg0 === "-F:") {
    separator = ":";
  } else {
    const rawSep = byteString(arg0.slice(2));
    separator = rawSep.indexOf("\\") >= 0 ? decodeString(rawSep) : rawSep;
  }
  const source = byteString(context.args[1]!);
  if (source.includes("@")) return undefined;
  const program = new AwkParser(source, builtinArities).parse();
  const budget = new Budget(context, options);
  const retention = new AwkRetention(Infinity, context.signal);
  return new AwkRuntime(program, context, budget, retention, [context.args[2]!], EMPTY_ARGS, separator, true, false, undefined).runSyncOrAsync();
}

export function awkCommand(options: TextProgramOptions = {}): CommandDefinition {
  return command("awk", async context => {
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    context.registerCleanup?.(() => fs.destroy());
    const work = Object.create(context, { fs: { value: fs } }) as typeof context;
    try {
      const fastRes = tryExecuteAwkFastSync(work, options);
      return fastRes !== undefined ? await fastRes : await executeAwkSlow(work, options);
    } finally { await fs.destroy(); }
  });
}

function executeAwkSlow(
  context: Parameters<CommandDefinition["execute"]>[0],
  options: TextProgramOptions,
): number | Promise<number> {
  {
    const budget = new Budget(context, options);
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
    let needsAsyncFlags = false;
    let index = 0;
    for (; index < context.args.length; index++) {
      const argument = context.args[index]!;
      if (argument === "--help" || argument === "-h") {
        const help = "Usage: awk [options] 'program' [file ...]\n  -F, --field-separator FS  Set the field separator\n  -v NAME=value            Assign a variable\n  -f, --file FILE           Read the program from a file\n  -e, --source PROGRAM      Add program text\n  -h, --help                Show this help\n";
        if (help.length > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
        return write(context, help).then(() => 0);
      }
      if (argument === "--") { index++; break; }
      if (argument === "-" || !argument.startsWith("-")) break;
      if (argument === "--characters-as-bytes" || argument === "-b") { budget.regexByteMode = true; continue; }
      if (argument === "--gen-pot" || argument === "-g") { generatePot = true; needsAsyncFlags = true; continue; }
      const equals = argument.indexOf("=");
      const option = argument.startsWith("--") ? argument.slice(0, equals < 0 ? undefined : equals) : `-${argument[1]}`;
      if (argument === "-I" || argument === "--trace") { inspection.trace = true; continue; }
      if (["-d", "--dump-variables", "-p", "--profile", "-o", "--pretty-print", "-D", "--debug"].includes(option)) {
        needsAsyncFlags = true;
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
      const attached = argument.startsWith("--") ? equals < 0 ? undefined : argument.slice(equals + 1) : argument.length > 2 ? argument.slice(2) : undefined;
      const value = attached ?? context.args[++index];
      if (value === undefined) throw new ProgramError(`${option} requires an argument`);
      if (flag === "l") {
        // A module selector, never a host-library or VFS payload read.
        const name = value.slice(value.lastIndexOf("/") + 1);
        if (name !== "ordchr" && name !== "ordchr.so") throw new ProgramError(`unsupported awk extension '${value}'`);
        ordchr = true;
      }
      if (flag === "F") assignments.push(`FS=${byteString(value)}`);
      if (flag === "v") {
        if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(value)) throw new ProgramError("-v requires a NAME=value assignment");
        assignments.push(byteString(value));
      }
      if (flag === "f" || flag === "E" || flag === "i") { needsAsyncFlags = true; break; }
      if (flag === "e") {
        programs.push(byteString(value));
        hasMain = true;
      }
    }
    if (!needsAsyncFlags) {
      if (!hasMain) {
        const programArg = context.args[index++];
        if (programArg === undefined) throw new ProgramError("missing awk program");
        programs.push(byteString(programArg));
      }
      const source = programs.length === 1 ? programs[0]! : programs.join("\n");
      if (!source.includes("@")) {
      const arities = ordchr ? ordchrArities : builtinArities;
      const program = new AwkParser(source, arities).parse();
      const hasInspection = inspection.trace !== undefined || inspection.dump !== undefined || inspection.profile !== undefined;
      const observer = hasInspection ? new AwkInspection(context, budget, inspection) : undefined;
      const remainingArgs = index >= context.args.length ? EMPTY_ARGS : context.args.slice(index);
      const maxRetained = options.maxRetainedBytes ?? Infinity;
      const retention = new AwkRetention(maxRetained, context.signal);
      return new AwkRuntime(program, context, budget, retention, remainingArgs, assignments, undefined, operandAssignments, ordchr, observer).runSyncOrAsync();
      }
    }
    return (async () => {
    programs.length = 0;
    assignments.length = 0;
    hasMain = false;
    ordchr = false;
    operandAssignments = true;
    generatePot = false;
    pretty = undefined;
    debug = undefined;
    hasProgramFile = false;
    index = 0;
    for (; index < context.args.length; index++) {
      const argument = context.args[index]!;
      if (argument === "--help" || argument === "-h") {
        const help = "Usage: awk [options] 'program' [file ...]\n  -F, --field-separator FS  Set the field separator\n  -v NAME=value            Assign a variable\n  -f, --file FILE           Read the program from a file\n  -e, --source PROGRAM      Add program text\n  -h, --help                Show this help\n";
        if (help.length > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
        return write(context, help).then(() => 0);
      }
      if (argument === "--") { index++; break; }
      if (argument === "-" || !argument.startsWith("-")) break;
      if (argument === "--characters-as-bytes" || argument === "-b") { budget.regexByteMode = true; continue; }
      if (argument === "--gen-pot" || argument === "-g") { generatePot = true; continue; }
      const equals = argument.indexOf("=");
      const option = argument.startsWith("--") ? argument.slice(0, equals < 0 ? undefined : equals) : `-${argument[1]}`;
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
      const attached = argument.startsWith("--") ? equals < 0 ? undefined : argument.slice(equals + 1) : argument.length > 2 ? argument.slice(2) : undefined;
      const value = attached ?? context.args[++index];
      if (value === undefined) throw new ProgramError(`${option} requires an argument`);
      if (flag === "l") {
        const name = value.slice(value.lastIndexOf("/") + 1);
        if (name !== "ordchr" && name !== "ordchr.so") throw new ProgramError(`unsupported awk extension '${value}'`);
        ordchr = true;
      }
      if (flag === "F") assignments.push(`FS=${byteString(value)}`);
      if (flag === "v") {
        if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(value)) throw new ProgramError("-v requires a NAME=value assignment");
        assignments.push(byteString(value));
      }
      if (flag === "f" || flag === "E" || flag === "i") programs.push(await readProgram(context, value));
      if (flag === "f" || flag === "E") hasProgramFile = true;
      if (flag === "e") programs.push(byteString(value));
      if (flag === "f" || flag === "e" || flag === "E") hasMain = true;
      if (flag === "E") { operandAssignments = false; index++; break; }
    }
    if (!hasMain) {
      const program = context.args[index++];
      if (program === undefined) throw new ProgramError("missing awk program");
      programs.push(byteString(program));
    }
    const source = programs.length === 1 ? programs[0]! : programs.join("\n");
    const arities = ordchr ? ordchrArities : builtinArities;
    const includes = new Map<string, string>();
    let parser = new AwkParser(source, arities, includes);
    let program;
    let sourceBytes = source.length;
    while (true) {
      budget.check(source); budget.step(sourceBytes);
      try { program = parser.parse(); break; }
      catch (error) {
        if (!(error instanceof AwkInclude)) throw error;
        const included = await readProgram(context, error.path);
        sourceBytes += included.length;
        if (sourceBytes > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
        includes.set(error.path, included);
        parser = new AwkParser(source, arities, includes);
      }
    }
    ordchr ||= program.ordchr === true;
    if (debug !== undefined) {
      if (!hasProgramFile) throw new ProgramError("debugging requires a program supplied with -f");
      const commands = await readProgram(context, debug);
      let run = false;
      for (const line of commands.split("\n")) {
        budget.step(line.length + 1);
        const action = line.trim();
        if (!action || action.startsWith("#")) continue;
        if (action === "quit" || action === "q") break;
        if (action === "run" || action === "r") {
          if (run) throw new ProgramError("batch debugging supports a single run");
          run = true;
        } else throw new ProgramError(`unsupported batch debugger command '${action}'; supported commands are run and quit`);
      }
      if (!run) return 0;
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
    const hasInspection = inspection.trace !== undefined || inspection.dump !== undefined || inspection.profile !== undefined;
    const observer = hasInspection ? new AwkInspection(context, budget, inspection) : undefined;
    const remainingArgs = index >= context.args.length ? EMPTY_ARGS : context.args.slice(index);
    return new AwkRuntime(program, context, budget, new AwkRetention(options.maxRetainedBytes ?? Infinity, context.signal), remainingArgs, assignments, undefined, operandAssignments, ordchr, observer).run();
    })();
  }
}
