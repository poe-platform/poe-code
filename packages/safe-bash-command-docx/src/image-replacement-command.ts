import {readFuseFileStream} from "@poe-code/safe-fs/core";
import { resolvePath } from "@poe-code/safe-fs/core";
import { archiveSettings, type ArchiveContext } from "safe-bash-docx-engine/archive";
import { DocxUsageError } from "safe-bash-docx-engine/argument-json";
import type { DocxInvocation } from "./command.js";
import type { DocxInspectionCommandRequest } from "./inspection-command.js";
import { replaceDocumentImage, type ImageReplacementData } from "safe-bash-docx-engine/image-replacement";
import { measurePackageResourceSerialization } from "safe-bash-docx-engine/ancillary-resources";
import { DocumentIo } from "safe-bash-docx-engine/io";
import type { DocxBinaryInput, DocxOperationArguments } from "safe-bash-docx-engine/operation-types";
import { PublicationError, type PublicationInput } from "safe-bash-docx-engine/publication";

export async function executeImageReplacementCommand(invocation: DocxInvocation, bytes: Uint8Array, input: PublicationInput | undefined, request: DocxInspectionCommandRequest, context: ArchiveContext): Promise<Uint8Array> {
  if (invocation.operation !== "images.replace") throw new DocxUsageError("Expected image replacement.");
  const settings = archiveSettings(context), options = invocation.options as DocxOperationArguments<"images.replace">;
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(limit => [limit.name, limit.value])));
  const output = options.output === undefined || options.output === "-" ? options.output : resolvePath(request.cwd, options.output);
  // The model requires canonical paths, including for the command's stdin route.
  const paths = [options.file, options.fallback].flatMap(source => source?.kind === "vfs" ? [resolvePath(request.cwd, source.path)] : []);
  let stdinPath = "/stdin";
  while (paths.includes(stdinPath)) stdinPath += "-";
  const normalizeSource = (source: DocxBinaryInput | undefined, argument: string): DocxBinaryInput | undefined => {
    if (source?.kind !== "vfs" || source.capability !== "command") return source;
    const reserved = source.path === "-" && invocation.sources?.some(item => item.argument === argument && item.format === "binary" && item.path === "-");
    return { ...source, path: reserved ? stdinPath : resolvePath(request.cwd, source.path) };
  };
  const file = normalizeSource(options.file, "file")!, fallback = normalizeSource(options.fallback, "fallback");
  if ((options.inPlace || output !== undefined && output !== "-") && invocation.inputs[0] !== "-" && !input) throw new PublicationError("unsupported-publication", "Image publication requires admitted input identity.");
  const envelope = (data: ImageReplacementData) => ({ version: 1, operation: "images.replace", ok: true, data, affected: data.changes.length, locations: data.changes.map(change => change.after), warnings: [], errors: [] });
  const human = (data: ImageReplacementData) => `docx images replace: ${data.dryRun ? "dry-run; " : ""}${data.changes.length} ${data.changes.length === 1 ? "occurrence" : "occurrences"} changed\n`;
  const data = await replaceDocumentImage(bytes, { operation: "images.replace", options: { ...options, file, ...(fallback === undefined ? {} : { fallback }), ...(output === undefined ? {} : { output }) }, ...(input ? { input } : {}) }, {
    ...settings, budget, encoding: { order: "input", compression: "deflate" }, filesystem: request.filesystem, stdout: request.stdout,
    ...(request.registerCleanup ? { registerCleanup: request.registerCleanup } : {}),
    admitPublication(planned): undefined {
      const size = output === "-" && !planned.dryRun ? 0 : options.json ? measurePackageResourceSerialization(envelope(planned), budget) + 1 : new TextEncoder().encode(human(planned)).length;
      const diagnostics = new TextEncoder().encode("docx: unsupported-publication: Document operation failed: unsupported-publication\n").length;
      budget.check("serializedOutput", size); budget.check("diagnosticBytes", diagnostics); budget.charge("retainedBytes", size * 8 + diagnostics * 8); budget.charge("work", size * 8 + diagnostics * 8);
      return undefined;
    },
    binaryResolver: { capability: "command", async *open(path, { signal, maxBytes }) {
      const source = { open: (inner: AbortSignal) => path === stdinPath ? request.stdin : readFuseFileStream(request.filesystem, path, { signal: inner }) };
      const io = new DocumentIo({ ...settings, budget, signal, limits: { ...settings.limits, maxArchiveBytes: maxBytes }, ...(request.registerCleanup ? { registerCleanup: request.registerCleanup } : {}) });
      try { signal.throwIfAborted(); yield await io.readBytes(source); } finally { await io.cleanup(); }
    } }
  });
  if (output === "-" && !data.dryRun) return new Uint8Array();
  return new TextEncoder().encode(options.json ? JSON.stringify(envelope(data)) + "\n" : human(data));
}
