import { builtInDirectContextExecutors, syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { evalSyncPandoc } from "./sync.js";
import {validatePandocOptions} from "./options.js";
import {createFileOutput} from "./file-output.js";
import {convertToOutput} from "./engine.js";
import {createCiteprocFilterCapability, type CiteprocFilterOptions} from "./citeproc-filters.js";
import {createJsonFilterCapability, type JsonFilterRuntime, type JsonStreamFilterRuntime} from "./json-filters.js";
import {createLuaFilterCapability} from "./lua-filters.js";
import {resolveConversionArgs} from "./defaults.js";
import {inspectCommand} from "./inspection.js";
import {PandocCliError} from "./cli.js";
import {PandocError, PandocWarningsError, UnknownReaderError} from "./errors.js";
import {defaultLimits} from "./execution.js";
import type {ConversionContext, FilterCapability} from "./types.js";
import {readFuseFileStream, readFuseFile, writeFuseFile, statFusePath, resolveFuseParent, resolveFusePath, mkdirFusePath, type FuseStat} from "@poe-code/safe-fs/core";
import {createOutputOperation, getCommandArguments, readBytes, FsError, type CommandDefinition, type CommandContext, type OutputOperation, type VirtualShellPlugin} from "safe-bash-contracts";
import {writeFileOutput} from "safe-bash-contracts/filesystem-output-budget";
import {compareObservedEntries} from "safe-bash-contracts/filesystem-identity";
import {pathOf} from "safe-bash-contracts/path";

export type {Limits as PandocLimits} from "./types.js";

export interface PandocCommandsOptions {
  readonly limits?: ConversionContext["limits"];
  readonly filters?: ConversionContext["filters"];
  /** Explicit registered interpreter for local JSON filters, e.g. python3 or node. */
  readonly jsonFilterCommand?: string;
  readonly citeproc?: CiteprocFilterOptions;
  readonly replace?: boolean;
}
const statuses: Readonly<Record<string, number>> = {
  E_FORMAT_REQUIRED: 2, E_FORMAT: 2, E_EXTENSION: 2, E_OPTION: 2, E_METADATA: 2,
  E_CAPABILITY: 3, E_WARNINGS: 3, E_PARSE: 4, E_AST: 4, E_ENCODING: 4,
  E_UNSUPPORTED_FEATURE: 5, E_RESOURCE_DENIED: 6, E_RESOURCE_MISSING: 6,
  E_LIMIT: 7, E_LAYOUT: 8, E_IO: 9, E_CANCELLED: 130
};

async function verifyOutputIdentity(context: CommandContext, owner: OutputOperation, output: string, target: FuseStat | null, paths: readonly string[], readsStdin: boolean): Promise<void> {
  const {signal} = owner;
  if (target && readsStdin && context.stdinInput?.stat && (context.stdinInput.stat.identityDomain === undefined || target.identityDomain === undefined
    || context.stdinInput.stat.identityDomain === target.identityDomain && context.stdinInput.stat.ino === target.ino && context.stdinInput.stat.dev === target.dev))
    throw new PandocError("E_IO", "convert", "Stdin/output identity conflicts or is unknown; refusing replacement");
  for (const path of paths) {
    if (path === output) throw new PandocError("E_IO", "convert", "Input and output alias");
    if (!target) continue;
    if (await owner.acquire(() => compareObservedEntries(context.fs, path, context.fs, output, {signal}), () => {}) !== "distinct")
      throw new PandocError("E_IO", "convert", "Input/output identity conflicts or is unknown; refusing replacement");
  }
}

function parseShebangCommand(bytes: Uint8Array): string | undefined {
  const line = new TextDecoder("utf-8").decode(bytes).split(/\r?\n/, 1)[0] ?? "";
  if (!line.startsWith("#!")) return undefined;
  const tokens = line.slice(2).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return undefined;
  const first = tokens[0]!.split("/").pop()!;
  if (first === "env") {
    const second = tokens.find((token, idx) => idx > 0 && !token.startsWith("-") && !token.includes("="));
    return second?.split("/").pop();
  }
  return first || undefined;
}

/** Explicit opt-in: SDK owns all parsing, validation and document conversion. */
export function createPandocCommand(options: PandocCommandsOptions = {}, hasCommand?: (name: string) => boolean): CommandDefinition {
  validatePandocOptions(options);
  const interpreter = options.jsonFilterCommand;
  const limits = {...options.limits};
  const configuredFilters = options.filters;
  const command: CommandDefinition = {name: "pandoc", description: "Convert documents with the original bounded TypeScript SDK", async execute(context) {
    context.signal.throwIfAborted();
    // Enroll the root scope before any invocation-owned I/O. stdout gets its own
    // child scope, so consumer closure cannot cancel a file destination.
    const invocation = createOutputOperation(context, {write: async () => {}});
    const makeJsonCapability = (commandName: string): FilterCapability => {
      const run = async (filter: Parameters<JsonFilterRuntime["run"]>[0] | Parameters<JsonStreamFilterRuntime["runStream"]>[0]): Promise<number> => {
        if (!context.invoke) throw new PandocError("E_CAPABILITY", "convert", "The command host cannot invoke a filter interpreter");
        // Dispatch directly; filter paths never become shell source or options.
        const input = filter.stdin;
        const result = await context.invoke(commandName, ["--", pathOf(context, filter.path), ...filter.args], {
          stdin: input instanceof Uint8Array ? (async function* () {yield input;})() : input,
          stdinIsDefault: false, stdout: filter.stdout, stderr: context.stderr, signal: filter.signal ?? invocation.signal
        });
        return result.exitCode;
      };
      return createJsonFilterCapability({run, runStream: run});
    };
    let stdout: ReturnType<typeof createOutputOperation> | undefined;
    let fileOutput: ReturnType<typeof createFileOutput> | undefined;
    let outputParent: Awaited<ReturnType<typeof resolveFuseParent>> | undefined;
    let outputEntry: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
    let outputFailure: {reason: unknown} | undefined;
    const deliveredLuaErrors = new WeakSet<PandocError>();
    try {
      const carrier = getCommandArguments(context);
      const decoder = new TextDecoder("utf-8", {fatal: true});
      for (let i = 0; i < carrier.args.length; i++) {
        try {if (decoder.decode(carrier.bytes(i)).includes("\0")) throw new Error();}
        catch {throw new PandocError("E_OPTION", "convert", "Arguments must be valid UTF-8 without NUL");}
      }
      const info = inspectCommand(carrier.args);
      if (info !== undefined) {
        stdout = invocation.child(context.stdout);
        await stdout.output.write(new TextEncoder().encode(info));
        return {exitCode: 0};
      }
      const maxBytes = Math.min(limits.inputBytes ?? defaultLimits.inputBytes, context.inputBudget?.maxBytes ?? Infinity);
      let total = 0;
      let readSignal = invocation.signal;
      const files = {
        cwd: context.cwd,
        stdin: context.stdinIsDefault ? [] : context.stdin,
        readFile: async (path: string, _signal: AbortSignal, remainingBytes?: number) => (stdout ?? invocation).acquire(async () => {
          const bound = Math.min(maxBytes, remainingBytes ?? maxBytes);
          const bytes = await readFuseFile(context.fs, pathOf(context, path), Number.isFinite(bound) ? {signal: readSignal, maxBytes: bound} : {signal: readSignal});
          total += bytes.byteLength;
          context.inputBudget?.check(total);
          return bytes;
        }, () => {}),
        readStream: async function* (path: string, _signal: AbortSignal, remainingBytes?: number) {
          const signal = readSignal;
          signal.throwIfAborted();
          const bound = Math.min(maxBytes, remainingBytes ?? maxBytes);
          let bytes = 0;
          const source = readFuseFileStream(context.fs, pathOf(context, path), {signal, chunkSize: 65536});
          for await (const chunk of readBytes(source, signal)) {
            bytes += chunk.byteLength;
            if (bytes > bound) throw new PandocError("E_LIMIT", "convert", "Input byte limit exceeded");
            total += chunk.byteLength;
            context.inputBudget?.check(total);
            yield chunk;
          }
        },
        // Parsing checks authority without acquiring or opening the destination.
        writeFile: async () => {}
      };
      const luaCapability = createLuaFilterCapability({
        async onError(error, message) {
          await context.stderr.write(new TextEncoder().encode(`${error.code}: `));
          for await (const bytes of message) await context.stderr.write(bytes);
          await context.stderr.write(new TextEncoder().encode("\n"));
          deliveredLuaErrors.add(error);
        },
        readFile: (path, signal) => files.readFile(path, signal ?? readSignal),
        ...(files.readStream ? {readStream: (path: string, signal: AbortSignal | undefined) => files.readStream!(path, signal ?? readSignal)} : {})
      });
      const dynamicCiteprocCapability = createCiteprocFilterCapability({...options.citeproc, readFile: (path, signal) => files.readFile(path, signal ?? readSignal)});
      const resolveJsonInterpreter = async (filterPath: string): Promise<string | undefined> => {
        if (!context.invoke || !hasCommand) return undefined;
        const lower = filterPath.toLowerCase();
        const extCandidates = lower.endsWith(".py") ? ["python3", "python"]
          : lower.endsWith(".js") || lower.endsWith(".cjs") || lower.endsWith(".mjs") ? ["node"]
          : lower.endsWith(".sh") ? ["sh", "bash"] : [];
        const matchedExt = extCandidates.find(candidate => hasCommand(candidate));
        if (matchedExt) return matchedExt;
        if (!["python3", "python", "node", "sh", "bash"].some(candidate => hasCommand(candidate))) return undefined;
        try {
          const bound = Math.min(limits.resourceBytes ?? defaultLimits.resourceBytes, maxBytes);
          const head = new Uint8Array(256);
          let retained = 0, length = 0;
          // Drain the source to preserve whole-script budget and error semantics,
          // retaining only the prefix used by interpreter detection.
          for await (const chunk of readBytes(readFuseFileStream(context.fs, pathOf(context, filterPath), {signal: readSignal, chunkSize: 16384}), readSignal)) {
            length += chunk.length;
            if (length > bound) throw new PandocError("E_LIMIT", "convert", "Filter script byte limit exceeded");
            total += chunk.length;
            context.inputBudget?.check(total);
            const count = Math.min(chunk.length, head.length - retained);
            head.set(chunk.subarray(0, count), retained);
            retained += count;
          }
          const shebangCmd = parseShebangCommand(head.subarray(0, retained));
          if (shebangCmd && hasCommand(shebangCmd)) return shebangCmd;
        } catch (error) {
          readSignal.throwIfAborted();
          if (error instanceof Error && error.name === "AbortError") {
            await (stdout ?? invocation).abort(error);
            throw error;
          }
          return undefined;
        }
        return undefined;
      };
      const defaultFilters: FilterCapability = {
        async supports(request) {
          if (request.kind === "lua" || request.kind === "citeproc") return true;
          return (await resolveJsonInterpreter(request.path)) !== undefined;
        },
        async applyJsonStream(streams, request, filterContext) {
          if (request.kind === "lua") return luaCapability.applyJsonStream!(streams, request, filterContext);
          if (request.kind !== "json") throw new PandocError("E_CAPABILITY", "convert", "This runtime supports JSON and Lua streams only");
          const resolved = await resolveJsonInterpreter(request.path);
          if (!resolved) throw new PandocError("E_CAPABILITY", "convert", "Filter capability does not support json processing");
          await makeJsonCapability(resolved).applyJsonStream!(streams, request, filterContext);
        },
        async apply(document, request, filterContext) {
          if (request.kind === "lua") return luaCapability.apply(document, request, filterContext);
          if (request.kind === "citeproc") return dynamicCiteprocCapability.apply(document, request, filterContext);
          const resolved = await resolveJsonInterpreter(request.path);
          if (!resolved) throw new PandocError("E_CAPABILITY", "convert", "Filter capability does not support json processing");
          return makeJsonCapability(resolved).apply(document, request, filterContext);
        }
      };
      const filters = interpreter !== undefined ? makeJsonCapability(interpreter) : (configuredFilters ?? defaultFilters);
      const parsed = await resolveConversionArgs(carrier.args, files, invocation.signal, {limits: {...limits, inputBytes: maxBytes}});
      for (const warning of parsed.warnings) {
        await context.stderr.write(new TextEncoder().encode(`[WARNING] ${warning}\n`));
        invocation.signal.throwIfAborted();
      }
      const protectedInputs = [...(parsed.options.referenceDoc ? [parsed.options.referenceDoc] : []), ...(parsed.operands ?? []), ...(parsed.options.metadataFiles ?? []), ...(parsed.options.pdfFonts ?? []), ...(parsed.options.template ? [parsed.options.template] : []), ...(parsed.options.includeInHeader ?? []), ...(parsed.options.includeBeforeBody ?? []), ...(parsed.options.includeAfterBody ?? [])];
      const protectedPaths = [...parsed.defaultsPaths.map(path => pathOf(context, path)), ...protectedInputs.filter(input => input.source && !("chunks" in input && input.chunks === files.stdin)).map(input => pathOf(context, input.source!))];
      const readsStdin = parsed.operands === undefined || parsed.operands.some(input => "chunks" in input && input.chunks === files.stdin);
      const destination = parsed.destination === undefined ? undefined : pathOf(context, parsed.destination);
      let expected: FuseStat | null = null;
      if (destination !== undefined) {
        if (!context.fs.publish) throw new PandocError("E_CAPABILITY", "convert", "Command -o requires atomic conditional file publication on this provider");
        outputParent = await invocation.acquire(() => resolveFuseParent(context.fs, destination, {signal: invocation.signal}), value => value.forget());
        try {
          outputEntry = await invocation.acquire(() => resolveFusePath(context.fs, destination, {signal: invocation.signal, followFinal: false}), value => value.forget());
          expected = outputEntry.attr;
        } catch (error) {if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;}
        if (expected && expected.type !== "file") throw new PandocError("E_IO", "convert", "Output must be a regular file; symlinks are refused");
        if (expected && !expected.revision) throw new PandocError("E_CAPABILITY", "convert", "Output provider cannot compare publication revisions");
        await verifyOutputIdentity(context, invocation, destination, expected, protectedPaths, readsStdin);
      } else {
        stdout = invocation.child(context.stdout);
        if (context.stdoutFile) {
          const path = context.stdoutFile.path;
          const target = await stdout.acquire(() => statFusePath(context.fs, path, {signal: stdout!.signal}), () => {});
          await verifyOutputIdentity(context, stdout, path, target, protectedPaths, readsStdin);
        }
      }
      const signal = stdout?.signal ?? invocation.signal;
      readSignal = signal;
      const inputs = (parsed.operands ?? [{chunks: files.stdin}]).map(input => "chunks" in input ? {...input, chunks: (async function* () {
        const source = (async function* () {yield* input.chunks;})();
        for await (const chunk of readBytes(source, signal)) {
          if (input.chunks === files.stdin) {
            total += chunk.byteLength;
            context.inputBudget?.check(total);
          }
          yield chunk;
        }
      })()} : input);
      const owner = stdout ?? invocation;
      const resourceFiles = {
        ...(context.fs.publish ? {
          writeStream: async (path: string, chunks: AsyncIterable<Uint8Array>) => owner.acquire(async () => {
            const parent = await resolveFuseParent(context.fs, path, {signal});
            const output = createFileOutput(context.fs, path, {expected: null, parent: parent.ino, ancestors: parent.ancestors, signal, maxBytes: parsed.limits?.resourceBytes ?? Infinity});
            try {
              for await (const bytes of chunks) await writeFileOutput(context, bytes, data => output.write(data, signal));
              await output.close(signal);
            } finally {
              try {await output.abort(new PandocError("E_CANCELLED", "convert", "Resource publication closed"));}
              finally {await parent.forget();}
            }
          }, () => {})
        } : {}),
        ...(files.readStream ? {readStream: (path: string) => files.readStream!(path, signal)} : {}),
        lstat: (path: string) => owner.acquire(() => statFusePath(context.fs, path, {signal, followFinal: false}), () => {}),
        readFile: (path: string, supplied?: {maxBytes?: number}) => owner.acquire(async () => {
          const bound = Math.min(supplied?.maxBytes ?? defaultLimits.resourceBytes, maxBytes);
          const bytes = await readFuseFile(context.fs, path, Number.isFinite(bound) ? {signal, maxBytes: bound} : {signal});
          total += bytes.byteLength;
          context.inputBudget?.check(total);
          return bytes;
        }, () => {}),
        mkdir: (path: string, supplied?: {recursive?: boolean}) => owner.acquire(async () => { await mkdirFusePath(context.fs, path, {signal, ...(supplied?.recursive === undefined ? {} : {recursive: supplied.recursive})}); }, () => {}),
        writeFile: (path: string, bytes: Uint8Array, supplied?: {flag?: "wx"}) => owner.acquire(() => writeFileOutput(context, bytes, data => writeFuseFile(context.fs, path, data, {signal, ...(supplied?.flag === undefined ? {} : {flag: supplied.flag})})), () => {})
      };
      const conversion = {workingFiles: {fs: context.fs, directory: pathOf(context, context.env.TMPDIR || context.cwd)}, limits: parsed.limits, signal, resourceFiles, resourceCwd: context.cwd, ...(filters === undefined ? {} : {filters})};
      if (destination !== undefined) {
        fileOutput = createFileOutput(context.fs, destination, {expected: expected?.revision ?? null, parent: outputParent!.ino, ancestors: outputParent!.ancestors, signal, maxBytes: parsed.limits?.outputBytes ?? Infinity});
        const owned = fileOutput;
        context.registerCleanup?.(() => owned.abort(new PandocError("E_CANCELLED", "convert", "Invocation closed")));
      }
      const result = await convertToOutput(inputs, parsed.options, {...conversion,
          output: fileOutput ? {
            write: bytes => writeFileOutput(context, bytes, data => fileOutput!.write(data, signal)),
            close: () => fileOutput!.close(signal), abort: reason => fileOutput!.abort(reason)
          } : {async write(bytes) {
            try {await stdout!.output.write(bytes);} catch (reason) {outputFailure = {reason}; throw reason;}
          }, close: () => stdout!.close(), abort: reason => stdout!.abort(reason)}});
      for (const diagnostic of result.diagnostics) await context.stderr.write(new TextEncoder().encode(
        `${diagnostic.code === "W_DUPLICATE_LINK_REFERENCE" ? "[WARNING]" : diagnostic.code + ":"} ${diagnostic.message}\n`));
      signal.throwIfAborted();
      return {exitCode: 0};
    } catch (error) {
      context.signal.throwIfAborted();
      if (outputFailure) throw outputFailure.reason;
      stdout?.signal.throwIfAborted();
      if (!(error instanceof PandocError) && !(error instanceof FsError)) throw error;
      if (error instanceof PandocCliError || error instanceof UnknownReaderError) {
        await context.stderr.write(new TextEncoder().encode(`${error.message}\n`));
        return {exitCode: error instanceof UnknownReaderError ? 21 : 6};
      }
      if (error instanceof PandocWarningsError && error.diagnostics.every(diagnostic => diagnostic.code === "W_DUPLICATE_LINK_REFERENCE")) {
        for (const diagnostic of error.diagnostics) await context.stderr.write(new TextEncoder().encode(`[WARNING] ${diagnostic.message}\n`));
        await context.stderr.write(new TextEncoder().encode("Failing because there were warnings.\n"));
        return {exitCode: 3};
      }
      const code = error instanceof PandocError ? error.code : "E_IO";
      if (!(error instanceof PandocError) || !deliveredLuaErrors.has(error))
        await context.stderr.write(new TextEncoder().encode(`${code}: ${error.message}\n`));
      return {exitCode: error instanceof PandocError && error.code === "E_AST" && error.format === "json" && error.operation !== "write" ? 64 : statuses[code] ?? 2};
    } finally {
      await fileOutput?.abort(new PandocError("E_CANCELLED", "convert", "Invocation closed"));
      await invocation.close();

      if (typeof (globalThis as { gc?: () => void }).gc === "function") {
        try { const gc = (globalThis as { gc?: () => void }).gc!; gc(); gc(); } catch { /* Optional host GC must not override the conversion result. */ }
      }
    }
  }};
  syncCommandEvaluators.evalSyncPandoc = evalSyncPandoc;
  if (options.limits === undefined && options.filters === undefined && options.jsonFilterCommand === undefined && options.citeproc === undefined) {
    builtInDirectContextExecutors.add(command.execute);
  }
  return command;
}
export function createPandocCommands(options: PandocCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPandocCommand(options)];
}
export function pandocCommands(options: PandocCommandsOptions = {}): VirtualShellPlugin {
  let checkCommand: ((name: string) => boolean) | undefined;
  const commands = [createPandocCommand(options, name => checkCommand?.(name) ?? false)], replace = options.replace ?? false;
  return {name: "pandoc-commands", setup(host) {
    checkCommand = name => host.commands.has(name);
    if (!replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, {replace});
  }};
}
