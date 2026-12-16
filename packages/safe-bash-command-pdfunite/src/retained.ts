import { outputIntentWarning } from "./output-intent-warning.js";
import { publishFileOutput as publish } from "safe-bash-contracts/filesystem-output";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget, PdfError, PdfFileSource, PdfRetainedDocument, copyRetainedPagesChunks, dictGet } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import type { PdfuniteLimits } from "./index.js";
export const pdfuniteUsage = "Usage: pdfunite [options] <PDF-sourcefile-1>..<PDF-sourcefile-n> <PDF-destfile>\n";
class MergeInputError extends Error {}

export async function executeRetainedUnite(context: CommandContext, argv: readonly string[], limits: Partial<PdfuniteLimits>, signal: AbortSignal): Promise<{ exitCode: number }> {
  const diagnostic = async (message: string, exitCode = 255) => { await writeBytes(context.stderr, new TextEncoder().encode(message), signal); return { exitCode }; };
  const paths: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-v" || arg === "--version") return diagnostic("pdfunite version 24.08.0\n", 0);
    if (["-h", "-help", "--help", "-?"].includes(arg)) return diagnostic(pdfuniteUsage, 0);
    if (arg === "--") { paths.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith("-")) return diagnostic(pdfuniteUsage, 99);
    paths.push(arg);
  }
  if (paths.length < 2) return diagnostic(pdfuniteUsage, 99);
  const memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined;
  const destination = paths.pop()!, storage = { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || "/tmp"), ...(memoryBudget ? { memoryBudget } : {}) };
  const charged = new Set<string>(); let inputBytes = 0, totalPages = 0, currentPath = "";
  async function* sources() {
    for (const path of paths) {
      currentPath = path;
      let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, failed = false;
      const damaged = `Syntax Error: Could not merge damaged documents ('${path}')\n`;
      try {
        try {
          const maximum = Math.min(limits.maxInputBytes ?? Infinity, context.inputBudget?.maxBytes ?? Infinity);
          source = await PdfFileSource.open(context.fs, resolvePath(context.cwd, path), { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: charged.has(path) ? maximum : maximum - inputBytes });
          if (!charged.has(path)) { inputBytes += source.size; charged.add(path); }
          context.inputBudget?.check(inputBytes);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(String(error.code))) throw new MergeInputError(`I/O Error: Couldn't open file '${path}': No such file or directory.\n${damaged}`);
          throw error;
        }
        let count = 0;
        try {
          document = await PdfRetainedDocument.open(source, storage, { recovery: "repair", signal, ...(limits.maxInputBytes === undefined ? {} : { maxDecodedBytes: limits.maxInputBytes }) });
          let objects = 0;
          if (limits.maxObjects !== undefined && limits.maxObjects !== Infinity) for await (const entry of document.crossReference.index.entries(signal)) if (entry.type !== "free" && ++objects > limits.maxObjects) throw new RangeError("Object limit exceeded");
          if (document.encryption || dictGet(document.crossReference.trailer, "Encrypt")) throw new MergeInputError(`Unimplemented Feature: Could not merge encrypted files ('${path}')\n`);
          for await (const ignored of document.pages()) { if (++totalPages > (limits.maxPages ?? Infinity)) throw new RangeError("Page limit exceeded"); count++; }
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof RangeError || (error instanceof PdfError && error.code === "E_LIMIT")) throw error;
          if (!(error instanceof PdfError)) throw error;
          throw new MergeInputError(`${error.code === "E_PASSWORD" || error.message === "Invalid PDF password" ? "Command Line Error: Incorrect password\n" : ""}${damaged}`);
        }
        function* indices() { for (let i = 0; i < count; i++) yield i; }
        yield { document, indices: indices() };
      } catch (error) { failed = true; throw error; }
      finally {
        const results = await Promise.allSettled([document?.close(), source?.close()]);
        if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    }
  }
  let output: PdfFileSource | undefined, failed = false;
  try {
    await mkdirFusePath(context.fs, storage.directory, { recursive: true, signal });
    const producer = copyRetainedPagesChunks(sources(), storage, { metadata: null, includeAttachments: true, includePageLabels: true, includeOutlines: true, omitXfa: true, includeOutputIntents: true,
      outputIntentWarning: warning => writeBytes(context.stderr, new TextEncoder().encode(outputIntentWarning(warning, currentPath)), signal),
      signal, ...(limits.maxPages === undefined ? {} : { maxPages: limits.maxPages }),
      ...(limits.maxOutputBytes === undefined ? {} : { maxOutputBytes: limits.maxOutputBytes }) });
    try { output = await PdfFileSource.fromStream(context.fs, storage.directory, producer, { ...(memoryBudget ? { memoryBudget } : {}), signal, ...(limits.maxOutputBytes === undefined ? {} : { maxInputBytes: limits.maxOutputBytes }) }); }
    finally { await producer.return(undefined); }
    try { await publish(context, resolvePath(context.cwd, destination), output.stream(0, output.size, signal), signal); }
    catch (error) { signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error; return await diagnostic(`I/O Error: Couldn't open file '${destination}'\n`); }
    return { exitCode: 0 };
  } catch (error) {
    failed = true; signal.throwIfAborted();
    if (error instanceof PdfError && error.code === "E_CAPABILITY") return await diagnostic(`pdfunite: ${error.message}\n`);
    if (error instanceof MergeInputError) return await diagnostic(error.message);
    throw error;
  } finally { await output?.close().catch(error => { if (!failed) throw error; }); }
}

