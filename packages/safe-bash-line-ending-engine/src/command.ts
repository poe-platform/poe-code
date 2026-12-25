import packageMetadata from "../package.json" with { type: "json" };
import { license } from "./license.js";
import { FsError, outputFailure, type ByteSink, type CommandDefinition } from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { Budget, LineEndingError, settings, filesystemMessage, type ConversionOptions, type Direction, type LineEndingCommandsOptions } from "./internal.js";
import { Lifecycle, Reader, Writer } from "./io.js";
import { Files, Stage } from "./stage.js";
import { convert } from "./convert.js";
import { localeEncoding } from "./locale.js";
import { FileInformation } from "./info.js";

export function createLineEndingExecutor(direction: Direction, options: LineEndingCommandsOptions): CommandDefinition["execute"] {
  const limits = settings(options);
  return async function execute(context) {
    let life: Lifecycle | undefined;
    const caller = context.signal;
    caller.throwIfAborted();
    context.checkBudget?.();
    const stdout = context.stdout;
    caller.throwIfAborted();
    const capability = stdout.ownedOutput;
    caller.throwIfAborted();
    const consumer = capability?.consumerClosed;
    caller.throwIfAborted();
    consumer?.throwIfAborted();
    const failureHandler = stdout[outputFailure];
    caller.throwIfAborted();
    consumer?.throwIfAborted();
    const registerCleanup = context.registerCleanup;
    caller.throwIfAborted();
    consumer?.throwIfAborted();
    const admission = { closed: false };
    const destination = capability ?? stdout;
    const write = async (bytes: Uint8Array): Promise<void> => {
      life!.assertOpen();
      const method = destination.write;
      life!.assertOpen();
      await Reflect.apply(method, destination, [bytes]);
    };
    const captured: ByteSink = {
      write,
      ...(capability ? { ownedOutput: { consumerClosed: consumer!, write } } : {}),
      ...(failureHandler ? { [outputFailure]: failureHandler } : {}),
    };
    const output = createOutputOperation({ signal: caller, ...(registerCleanup ? { registerCleanup(cleanup) {
      caller.throwIfAborted();
      Reflect.apply(registerCleanup, context, [() => { admission.closed = true; return cleanup(); }]);
    } } : {}) }, captured);
    const budget = new Budget(context, limits, output.signal, caller, admission);
    let failure: { reason: unknown } | undefined;
    let primary: { reason: unknown } | undefined;
    let status = 0;
    try {
      life = new Lifecycle(budget, output, captured, caller, admission);
      const active = life;
      const files = new Files(active);
      const args = await budget.arguments();
      const flags: ConversionOptions = { keepBom: direction === "unix2dos", addBom: false, keepUtf16: false, assume: "bytes", force: false, quiet: false, newline: false, sevenBit: false, mac: false, keepDate: false, newFile: false, addEol: false, verbose: false, allowChown: false };
      let toStdout = false, errorBinary = false;
      let symlinks: "skip" | "follow" | "replace" = "skip";
      const information = new FileInformation(active);
      const diagnostic = async (text: string) => { await active.diagnostic(`${direction}: ${text}\n`); };
      const converted = async (result: Awaited<ReturnType<typeof convert>>, name: string, destination: string) => {
        if (flags.quiet) return;
        const outFormat = flags.keepUtf16 ? result.encoding : localeEncoding(context.env);
        const encoding = result.encoding ? `${result.encoding} ` : "";
        const target = result.encoding ? `${outFormat} ` : "";
        await diagnostic(`converting ${encoding}file ${name} to ${flags.newFile ? `${target}file ${destination} in ` : target}${direction === "dos2unix" ? "Unix" : flags.mac ? "Mac" : "DOS"} format...`);
      };
      const file = async (name: string, destination: string) => {
        let errorLabel = destination, regular = false;
        try {
          budget.file();
          const inputPath = files.path(name);
          const outputPath = files.path(destination);
          const expected = await files.stat(outputPath, symlinks === "follow");
          const readOnly = !flags.newFile && (toStdout || information.flags.size > 0);
          if (!readOnly && symlinks === "skip" && expected?.attr.type === "symlink") {
            if (!flags.quiet) await diagnostic(flags.newFile ? `Skipping ${name}, output file ${destination} is a symbolic link.` : `Skipping symbolic link ${name}.`);
            return;
          }
          errorLabel = name;
          let input = await files.stat(inputPath);
          if (!input || input.attr.type !== "file" && input.attr.type !== "symlink") {
            if (!flags.quiet) {
              if (!input) { status = 2; await diagnostic(`${name}: No such file or directory`); }
              await diagnostic(`Skipping ${name}, not a regular file.`);
            }
            return;
          }
          const path = inputPath;
          if (input.attr.type === "symlink") {
            input = await files.stat(path, true);
            if (!input || input.attr.type !== "file") {
              if (!flags.quiet) await diagnostic(`Skipping symbolic link ${name}, target is not a regular file.`);
              return;
            }
          }
          regular = true;
          if (readOnly) {
            const reader = new Reader(active);
            try {
              await reader.open(input);
              if (information.flags.size) await information.print(direction, reader, flags, name);
              else {
                const writer = new Writer(active, bytes => active.stdout(bytes));
                try {
                  const result = await convert(direction, reader, writer, active, flags, name, true);
                  if ((result.kind === "unicode" || result.kind === "binary" && errorBinary) && !flags.quiet) status ||= 1;
                  if (result.kind === "ok") await converted(result, name, destination);
                } finally { writer.release(); }
              }
            } finally { await reader.close(); }
            return;
          }
          if (expected && expected.attr.type !== "file" && !(symlinks === "replace" && expected.attr.type === "symlink")) throw new LineEndingError("file conversion requires regular-file output");
          const reader = new Reader(active);
          const stage = new Stage(files, outputPath, expected);
          const writer = new Writer(active, bytes => stage.append(bytes));
          let failed: { reason: unknown } | undefined;
          try {
            await reader.open(input);
            errorLabel = "Failed to open temporary output file";
            await stage.open(symlinks === "follow");
            errorLabel = name;
            if (await files.stat(outputPath, symlinks === "follow") !== undefined && expected === undefined) throw new LineEndingError("destination appeared during acquisition");
            const result = await convert(direction, reader, writer, active, flags, name, false);
            await reader.close();
            if (result.kind === "ok") {
              await stage.publish(input.attr, flags);
              await converted(result, name, destination);
            } else if ((result.kind === "unicode" || result.kind === "binary" && errorBinary) && !flags.quiet) status ||= 1;
            else if (result.kind === "bom-error" && !flags.quiet) await diagnostic(`problems converting file ${name}${flags.newFile ? ` to file ${destination}` : ""}`);
          } catch (error) { failed = { reason: error }; }
          try { await reader.close(); await stage.cleanup(); }
          catch (error) { throw failed ? new AggregateError([failed.reason, error], "line-ending conversion and cleanup failed") : error; }
          finally { writer.release(); }
          if (failed) throw failed.reason;
        } catch (error) {
          active.assertOpen();
          if (!(error instanceof FsError)) throw error;
          if (!flags.quiet) {
            status = 2;
            await diagnostic(`${errorLabel}: ${filesystemMessage(error)}`);
            await diagnostic(regular ? `problems converting file ${name}${flags.newFile ? ` to file ${destination}` : ""}` : `Skipping ${name}, not a regular file.`);
          }
        }
      };
      const stdin = async (): Promise<void> => {
        const reader = new Reader(active);
        const writer = new Writer(active, bytes => active.stdout(bytes));
        await reader.open();
        if (information.flags.size) await information.print(direction, reader, flags, "");
        else {
          const result = await convert(direction, reader, writer, active, flags, "stdin", true);
          if ((result.kind === "unicode" || result.kind === "binary") && !flags.quiet) status ||= 1;
        }
      };
      let paired = true, processOptions = true, sawFile = false, stop = false;
      let index = 0;
      for (; index < args.length && !stop; index++) {
        const argument = args[index]!;
        if (processOptions && argument.startsWith("-")) {
          switch (argument) {
            case "-": sawFile = true; await stdin(); break;
            case "--": processOptions = false; break;
            case "-b": case "--keep-bom": flags.keepBom = true; break;
            case "-r": case "--remove-bom": flags.keepBom = false; flags.addBom = false; break;
            case "-m": case "--add-bom": flags.addBom = true; break;
            case "-f": case "--force": flags.force = true; break;
            case "-s": case "--safe": flags.force = false; break;
            case "--error-binary": errorBinary = true; break;
            case "--no-error-binary": errorBinary = false; break;
            case "-q": case "--quiet": flags.quiet = true; flags.verbose = false; break;
            case "-v": case "--verbose": flags.verbose = true; flags.quiet = false; break;
            case "-e": case "--add-eol": flags.addEol = true; break;
            case "--no-add-eol": flags.addEol = false; break;
            case "--allow-chown": flags.allowChown = true; break;
            case "--no-allow-chown": flags.allowChown = false; break;
            case "-i": case "--info": information.configure(""); break;
            case "-l": case "--newline": flags.newline = true; break;
            case "-k": case "--keepdate": flags.keepDate = true; break;
            case "-u": case "--keep-utf16": flags.keepUtf16 = true; break;
            case "-ul": case "--assume-utf16le": delete flags.codePage; flags.assume = "le"; break;
            case "-ub": case "--assume-utf16be": delete flags.codePage; flags.assume = "be"; break;
            case "-7": delete flags.codePage; flags.sevenBit = true; flags.assume = "bytes"; break;
            case "-ascii": delete flags.codePage; flags.assume = "bytes"; flags.sevenBit = false; flags.keepUtf16 = false; break;
            case "-iso": case "-437": case "-850": case "-860": case "-863": case "-865": case "-1252":
              if (argument === "-iso" && flags.verbose) await diagnostic("active code page: 0");
              flags.codePage = argument === "-850" ? 850 : argument === "-860" ? 860 : argument === "-863" ? 863 : argument === "-865" ? 865 : argument === "-1252" ? 1252 : 437;
              flags.sevenBit = false; flags.assume = "bytes";
              break;
            case "-S": case "--skip-symlink": symlinks = "skip"; break;
            case "-F": case "--follow-symlink": symlinks = "follow"; break;
            case "-R": case "--replace-symlink": symlinks = "replace"; break;
            case "-o": case "--oldfile": case "-n": case "--newfile": case "-O": case "--to-stdout":
              if (!paired) { await diagnostic(`target of file ${args[index - 1]} not specified in new-file mode`); status = 1; sawFile = true; stop = true; }
              flags.newFile = argument === "-n" || argument === "--newfile";
              if (argument !== "-O" && argument !== "--to-stdout") information.flags.clear();
              if (!flags.newFile) toStdout = argument === "-O" || argument === "--to-stdout";
              break;
            case "-c": case "--convmode": {
              const mode = args[++index];
              if (mode === undefined) { await diagnostic(`option '${argument}' requires an argument`); status = 1; sawFile = true; stop = true; }
              else if (mode.toLowerCase() === "ascii") { delete flags.codePage; flags.sevenBit = false; flags.assume = "bytes"; flags.keepUtf16 = false; }
              else if (mode.toLowerCase() === "iso") { if (flags.verbose) await diagnostic("active code page: 0"); flags.codePage = 437; flags.sevenBit = false; flags.assume = "bytes"; }
              else if (mode.toLowerCase() === "mac") flags.mac = true;
              else if (mode.toLowerCase() === "7bit") { delete flags.codePage; flags.sevenBit = true; flags.assume = "bytes"; }
              else { await diagnostic(`invalid ${mode} conversion mode specified`); status = 1; sawFile = true; stop = true; }
              break;
            }
            case "-V": case "--version":
            case "-L": case "--license":
            case "-h": case "--help": {
              const text = argument === "-V" || argument === "--version"
                ? `${direction} (Safe Bash) ${packageMetadata.version}\nVirtual filesystem; UTF-16 and ISO conversion support.\nMessages are English; native locale catalogs are not used.\n`
                : argument === "-L" || argument === "--license" ? license
                : `Usage: ${direction} [options] [file ...] [-n infile outfile ...]
Virtual byte/UTF-16 profile; messages are English.
  -h, --help              display this help and exit
  -V, --version           display implementation version and capabilities
  -L, --license           display the software license
  -o, --oldfile            convert files in place (default)
  -n, --newfile            convert input/output file pairs
  -O, --to-stdout          write converted files to standard output
  -i[FLAGS], --info[=FLAGS] inspect line endings, BOM, and text/binary status
  -c, --convmode MODE      ascii, 7bit, iso, or mac
  -ascii, -7, -iso         select byte conversion mode
  -437 -850 -860 -863 -865 -1252  select the ISO mode code page
  -b, --keep-bom           keep an input BOM
  -r, --remove-bom         remove the BOM
  -m, --add-bom            add a BOM
  -u, --keep-utf16         preserve UTF-16 encoding
  -ul, --assume-utf16le    assume UTF-16 little endian without a BOM
  -ub, --assume-utf16be    assume UTF-16 big endian without a BOM
  -e, --add-eol            add a missing final line break
      --no-add-eol         leave the last line as is (default)
  -l, --newline            add an additional converted line break
  -f, --force              convert binary files
  -s, --safe               skip binary files (default)
      --error-binary       return an error when a binary file is skipped
      --no-error-binary    skip binary files without an error (default)
  -q, --quiet              suppress conversion messages and errors
  -v, --verbose            report encoding and line-break details
  -k, --keepdate           preserve the input modification time
  -S, --skip-symlink       leave symbolic links unchanged (default)
  -F, --follow-symlink     convert symbolic link targets
  -R, --replace-symlink    replace links with converted files
      --allow-chown        allow ownership changes on replacement
      --no-allow-chown     require unchanged ownership (default)
  --                      treat remaining arguments as file names
  -                       read standard input
`;
              const bytes = new TextEncoder().encode(text);
              budget.emitted(bytes.length); await active.stdout(bytes); stop = true; sawFile = true; paired = true; break;
            }
            default:
              if (argument.startsWith("--info=")) information.configure(argument.slice(7));
              else if (argument.startsWith("-i")) information.configure(argument.slice(2));
              else throw new LineEndingError(`unsupported option in virtual profile: ${argument}`);
          }
        } else {
          sawFile = true;
          if (!flags.newFile) await file(argument, argument);
          else if (paired) paired = false;
          else { await file(args[index - 1]!, argument); paired = true; }
        }
      }
      if (!sawFile) await stdin();
      if (!paired) { await diagnostic(`target of file ${args[Math.min(index - 1, args.length - 1)]} not specified in new-file mode`); status = 1; }
    } catch (error) {
      primary = { reason: error };
      if (error instanceof LineEndingError && !budget.executionFailure && life && !output.signal.aborted) {
        status = error.status;
        try { await life.diagnostic(`${direction}: ${error.message}\n`); }
        catch (reporting) { failure = budget.executionFailure ?? { reason: new AggregateError([error, reporting], "line-ending failure reporting failed") }; }
      } else failure = { reason: error };
    }
    try { await output.close(); }
    catch (cleanup) { const previous = failure ?? primary; failure = { reason: previous ? new AggregateError([previous.reason, cleanup], "line-ending execution and cleanup failed") : cleanup }; }
    caller.throwIfAborted(); output.signal.throwIfAborted();
    if (life?.diagnosticCancellation) throw life.diagnosticCancellation.reason;
    if (failure) throw failure.reason;
    return { exitCode: status };
  };
}
