import { resolvePath, readFuseFileStream } from "@poe-code/safe-fs/core";
import { archiveSettings, type ArchiveContext } from "safe-bash-docx-engine/archive";
import type { DocxInvocation } from "./command.js";
import type { DocxInspectionCommandRequest } from "./inspection-command.js";
import { PublicationError, type PublicationInput } from "safe-bash-docx-engine/publication";
import { executeDocumentBatch, type DocumentBatchOptions } from "safe-bash-docx-engine/batch";
import { DocumentIo } from "safe-bash-docx-engine/io";

export async function executeBatchCommand(invocation: DocxInvocation, bytes: Uint8Array, input: PublicationInput | undefined, request: DocxInspectionCommandRequest, context: ArchiveContext): Promise<Uint8Array> {
  const options = invocation.options;
  const settings = archiveSettings(context);
  const output = options.output === undefined ? undefined : options.output === "-" ? "-" : resolvePath(request.cwd, options.output as string);
  if ((options.inPlace || output !== undefined && output !== "-") && invocation.inputs[0] !== "-" && !input)
    throw new PublicationError("unsupported-publication", "File publication requires admitted input identity.");
  const {version, operations, ...intent} = options;
  const data = await executeDocumentBatch(bytes, {version, operations}, {...intent, ...(input ? {input} : {}), ...(output === undefined ? {} : {output})} as DocumentBatchOptions, { ...context,
    encoding: {order: "input", compression: "deflate"}, filesystem: request.filesystem, stdout: request.stdout,
    ...(request.registerCleanup ? {registerCleanup: request.registerCleanup} : {}),
    binaryResolver: { capability: "command", filesystem: request.filesystem, async *open(path, { signal, maxBytes }) {
      const source = { open: (inner: AbortSignal) => readFuseFileStream(request.filesystem, resolvePath(request.cwd, path), { signal: inner }) };
      const io = new DocumentIo({ ...settings, signal, limits: { ...settings.limits, maxArchiveBytes: maxBytes }, ...(request.registerCleanup ? { registerCleanup: request.registerCleanup } : {}) });
      try { signal.throwIfAborted(); yield await io.readBytes(source); } finally { await io.cleanup(); }
    } }
  });
  if (data.publication && output === "-" && !options.dryRun) return new Uint8Array();
  const affected = data.results.reduce((sum, result) => sum + result.affected, 0);
  return new TextEncoder().encode(options.json ? JSON.stringify({ version: 1, operation: "batch", ok: true, data, warnings: [], errors: [], affected, locations: [] }) + "\n"
    : `docx batch: ${options.dryRun ? "dry-run; " : ""}${data.results.length} operations; ${affected} changes\n`);
}
