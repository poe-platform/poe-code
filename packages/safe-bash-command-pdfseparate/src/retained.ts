import { publishFileOutput as publish } from "safe-bash-contracts/filesystem-output";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { PdfError, PdfFileSource, PdfMemoryBudget, PdfRetainedDocument, PdfStagedOutputs, splitRetainedPagesChunks, encryptRetainedPdfChunks, type PdfOutputEntry } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { parsePdfseparateSpec, type PdfseparatePlan } from "./parse.js";
import type { PdfseparateLimits } from "./index.js";

export async function executeRetainedSeparate(context: CommandContext, plan: PdfseparatePlan, limits: Partial<PdfseparateLimits>, signal: AbortSignal): Promise<{ exitCode: number }> {
  const memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined;
  const storage = { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || "/tmp"), ...(memoryBudget ? { memoryBudget } : {}) };
  const diagnostic = async (message: string) => { await writeBytes(context.stderr, new TextEncoder().encode(message), signal); return { exitCode: 99 }; };
  const damaged = `Syntax Error: Could not extract page(s) from damaged file ('${plan.srcPath}')\n`;
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, outputs: PdfStagedOutputs | undefined, failed = false;
  try {
    await mkdirFusePath(context.fs, storage.directory, { recursive: true, signal });
    try {
      source = await PdfFileSource.open(context.fs, resolvePath(context.cwd, plan.srcPath), { signal,
        ...(memoryBudget ? { memoryBudget } : {}),
        maxInputBytes: Math.min(limits.maxInputBytes ?? Infinity, context.inputBudget?.maxBytes ?? Infinity) });
      context.inputBudget?.check(source.size);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(String(error.code))) {
        const message = { ENOENT: "No such file or directory", ENOTDIR: "Not a directory", EACCES: "Permission denied", EISDIR: "Is a directory" };
        return await diagnostic(`I/O Error: Couldn't open file '${plan.srcPath}': ${message[error.code as keyof typeof message]}.\n${damaged}`);
      }
      throw error;
    }
    let count = 0;
    try {
      document = await PdfRetainedDocument.open(source, storage, { recovery: "repair", signal,
        ...(limits.maxInputBytes === undefined ? {} : { maxDecodedBytes: limits.maxInputBytes }) });
      let objects = 0;
      if (limits.maxObjects !== undefined && limits.maxObjects !== Infinity) for await (const entry of document.crossReference.index.entries(signal)) if (entry.type !== "free" && ++objects > limits.maxObjects) throw new RangeError("Object limit exceeded");
      for await (const ignored of document.pages()) { if (++count > (limits.maxPages ?? Infinity)) throw new RangeError("Page limit exceeded"); }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RangeError || (error instanceof PdfError && error.code === "E_LIMIT")) throw error;
      if (!(error instanceof PdfError)) throw error;
      return await diagnostic(`${error.code === "E_PASSWORD" || error.message === "Invalid PDF password" ? "Command Line Error: Incorrect password\n" : ""}${damaged}`);
    }
    const end = plan.lastPage !== 0 ? plan.lastPage : count;
    if (plan.firstPage > end) {
      return await diagnostic(`Command Line Error: Wrong page range given: the first page (${plan.firstPage}) can not be after the last page (${end}).\n`);
    }
    const spec = parsePdfseparateSpec(plan.pattern, end > plan.firstPage);
    if ("error" in spec) return await diagnostic(spec.error);
    if (plan.firstPage < 0 || plan.firstPage > count) return await diagnostic(`Internal Error: Illegal pageNo: ${plan.firstPage}(${count})\n`);
    const { format } = spec;
    const doc = document; let outputBytes = 0;
    async function* entries(): AsyncGenerator<PdfOutputEntry> {
      function* indices() { for (let page = plan.firstPage; page <= Math.min(count, end); page++) yield page - 1; }
      for await (const { index, chunks: producer } of splitRetainedPagesChunks(doc, indices(), storage,
        { preserveInfo: true, preserveCatalog: true, selectPageLabels: true, signal, maxOutputBytes: limits.maxOutputBytes ?? Infinity })) {
        async function* chunks() {
          let plaintext: PdfFileSource | undefined, failed = false;
          try {
            if (doc.encryption) plaintext = await PdfFileSource.fromStream(storage.fs, storage.directory, producer, { signal, ...(memoryBudget ? { memoryBudget } : {}), maxInputBytes: (limits.maxOutputBytes ?? Infinity) - outputBytes });
            const output = plaintext ? encryptRetainedPdfChunks(plaintext, storage, { encryption: doc.encryption, signal, maxOutputBytes: (limits.maxOutputBytes ?? Infinity) - outputBytes }) : producer;
            for await (const bytes of output) {
              if (bytes.length > (limits.maxOutputBytes ?? Infinity) - outputBytes) throw new RangeError("Output byte limit exceeded");
              outputBytes += bytes.length; yield bytes;
            }
          } catch (error) { failed = true; throw error; }
          finally { await plaintext?.close().catch(error => { if (!failed) throw error; }); }
        }
        yield { name: format(index + 1), chunks: chunks() };
      }
    }
    const producer = entries();
    try { outputs = await PdfStagedOutputs.create(storage, producer, { signal }); }
    catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof PdfError) || error.code === "E_LIMIT") throw error;
      return await diagnostic(damaged);
    }
    finally { await producer.return(undefined); }
    for await (const entry of outputs.entries()) {
      try { await publish(context, resolvePath(context.cwd, entry.name), entry.contents(), signal); }
      catch (error) { signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error; return await diagnostic(`I/O Error: Couldn't open file '${entry.name}'\n`); }
    }
    if (plan.lastPage > count) return await diagnostic(`Internal Error: Illegal pageNo: ${count + 1}(${count})\n`);
    return { exitCode: 0 };
  } catch (error) { failed = true; throw error; }
  finally {
    try {
      const results = await Promise.allSettled([outputs?.close(), document?.close(), source?.close()]);
      if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
    } finally { memoryBudget?.close(); }
  }
}

