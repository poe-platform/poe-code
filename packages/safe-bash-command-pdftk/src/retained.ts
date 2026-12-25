import { confirmPdftkOverwrite, drainPdftkSteps, PdftkStdin } from "./interaction.js";
import { publishFileOutput as publish } from "safe-bash-contracts/filesystem-output";
import { mkdirFusePath, readFuseFileStream, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { compareAttachmentPaths } from "./attachment-order.js";
import { assembleRetainedPdftk } from "./retained-assembly.js";
import { retainedInfoUpdates } from "./retained-info-updates.js";
import { retainedBurst } from "./retained-burst.js";
import { retainedOutput } from "./retained-output.js";
import { retainedUnpack } from "./retained-unpack.js";
import { retainedFdf } from "./retained-fdf.js";
import { retainedFieldReport } from "./retained-fields.js";
import { PdfPasswordError, PdfError, PdfFileSource, PdfMemoryBudget, PdfRetainedDocument, dictGet, retainedCosObjects, type PdfCosArray } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import type { PdftkArguments } from "./arguments.js";
import { retainedInspectionReport } from "./retained-inspection.js";

export async function executeRetainedPdftk(context: CommandContext, options: PdftkArguments, stdin: PdftkStdin, memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined): Promise<{ exitCode: number }> {
  const signal = context.signal, storage = { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || "/tmp"), ...(memoryBudget ? { memoryBudget } : {}) };
  const handles = new Map<string, PdftkArguments["inputs"][number]>();
  for (const input of options.inputs) { handles.set(input.handle, input); if (!handles.has("")) handles.set("", input); }
  const primary = options.inputs[0]!;
  let idInput = handles.values().next().value!;
  if (options.keepFinalId) for (const input of handles.values()) idInput = input;
  let selectedId: PdfCosArray | undefined;
  const counts = new Map<PdftkArguments["inputs"][number], number>();
  const inputs = new Map<string, PdfFileSource | undefined>();
  const formPath = options.operation === "fill_form" ? options.opArgs[0] ?? "-" : undefined;
  const infoPath = options.operation === "update_info" || options.operation === "update_info_utf8" ? options.opArgs[0] ?? "-" : undefined;
  const overlayPath = ["stamp", "multistamp", "background", "multibackground"].includes(options.operation) ? options.opArgs[0] ?? "-" : undefined;
  const attachmentPaths: string[] = []; let attachmentPage: string | undefined;
  if (options.operation === "attach_files") for (let i = 0; i < options.opArgs.length; i++) {
    if (options.opArgs[i]!.toLowerCase() === "to_page") attachmentPage = options.opArgs[++i];
    else attachmentPaths.push(options.opArgs[i]!);
  }
  attachmentPaths.sort(compareAttachmentPaths);
  async function* attachments() {
    for (const path of attachmentPaths) { const source = inputs.get(path); if (source) yield { filename: path.slice(path.lastIndexOf("/") + 1), chunks: source.stream(0, source.size, signal) }; }
  }
  let assembled: Awaited<ReturnType<typeof assembleRetainedPdftk>> | undefined;
  let overlayDocument: PdfRetainedDocument | undefined;
  let document: PdfRetainedDocument | undefined, output: PdfFileSource | undefined, total = 0, failed = false;
  const diagnostic = async (message: string) => { await writeBytes(context.stderr, new TextEncoder().encode(message), signal); return { exitCode: 1 }; };
  async function prompt(message: string) {
    const answer = await stdin.prompt(message);
    context.inputBudget?.check(total + stdin.bytes);
    return answer;
  }
  async function confirmOutput(path: string) {
    if (!options.doAsk) return;
    try { await statFusePath(context.fs, resolvePath(context.cwd, path), { signal }); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    await drainPdftkSteps(confirmPdftkOverwrite(path), prompt, signal);
  }
  try {
    await mkdirFusePath(context.fs, storage.directory, { recursive: true, signal });
    const maximum = (context.inputBudget?.maxBytes ?? Infinity) - stdin.bytes;
    if (options.inputs.some(input => input.file === "-") || attachmentPaths.includes("-") || overlayPath === "-" || infoPath === "-" || formPath === "-") {
      const source = await PdfFileSource.fromStream(context.fs, storage.directory, context.stdin, { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: maximum });
      inputs.set("-", source); total += source.size; context.inputBudget?.check(total + stdin.bytes);
    }
    for (const input of [...options.inputs, ...attachmentPaths.map(file => ({ file })), ...(overlayPath !== undefined ? [{ file: overlayPath }] : []), ...(infoPath !== undefined ? [{ file: infoPath }] : []), ...(formPath !== undefined ? [{ file: formPath }] : [])]) {
      if (inputs.has(input.file)) continue;
      let source: PdfFileSource;
      try {
        const path = resolvePath(context.cwd, input.file);
        source = input.file === infoPath
          ? await PdfFileSource.fromStream(context.fs, storage.directory, readFuseFileStream(context.fs, path, { signal }), { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: maximum - total })
          : await PdfFileSource.open(context.fs, path, { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: maximum - total });
      }
      catch (error) {
        signal.throwIfAborted();
        if ((error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(String(error.code))) || (error instanceof PdfError && error.message === "PDF source must be a regular file")) { inputs.set(input.file, undefined); continue; }
        throw error;
      }
      inputs.set(input.file, source); total += source.size; context.inputBudget?.check(total + stdin.bytes);
    }
    // Validate every supplied document in operand order, but keep only one
    // object's/page's state active at a time, including unused secondary inputs.
    for (const input of options.inputs) {
      const source = inputs.get(input.file); if (!source) return await diagnostic(`Error: Unable to find file '${input.file}'\n`);
      try {
        while (true) {
          try { document = await PdfRetainedDocument.open(source, storage, { signal, recovery: "repair", ...(input.password ? { password: input.password } : {}) }); break; }
          catch (error) {
            signal.throwIfAborted();
            if (!options.doAsk || !(error instanceof PdfPasswordError)) throw error;
            const answer = await prompt(`Input PDF password for '${input.file}': `);
            if (answer === undefined) throw error;
            input.password = answer;
          }
        }
        if (input === idInput) selectedId = document.crossReference.idArray;
        for await (const object of retainedCosObjects(document, storage, { signal })) if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
        let count = 0; for await (const ignored of document.pages()) { void ignored; count++; } counts.set(input, count);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof PdfError) || error.code === "E_LIMIT" || error.code === "E_CANCELLED") throw error;
        return await diagnostic(`Error: Failed to open PDF '${input.file}': ${error.message}\n`);
      }
      await document.close(); document = undefined; await source.releaseCache();
    }
    document = await PdfRetainedDocument.open(inputs.get(primary.file)!, storage, { signal, recovery: "repair", ...(primary.password ? { password: primary.password } : {}) });
    const formSource = formPath === undefined ? undefined : inputs.get(formPath);
    if (formPath !== undefined && !formSource) return await diagnostic(`Error: Unable to open form data file '${formPath}'\n`);
    const infoSource = infoPath === undefined ? undefined : inputs.get(infoPath);
    if (infoPath !== undefined && !infoSource) return await diagnostic(`Error: Unable to open info file '${infoPath}'\n`);
    let overlayPages = 0;
    if (overlayPath !== undefined) {
      const source = inputs.get(overlayPath); if (!source) return await diagnostic(`Error: Unable to open '${overlayPath}'\n`);
      overlayDocument = await PdfRetainedDocument.open(source, storage, { signal, recovery: "repair" });
      for await (const object of retainedCosObjects(overlayDocument, storage, { signal })) if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
      for await (const ignored of overlayDocument.pages()) { void ignored; overlayPages++; }
    }
    async function* stampPages() { if (overlayPages) for (let targetIndex = 0; targetIndex < counts.get(primary)!; targetIndex++) yield { targetIndex, sourceIndex: options.operation.startsWith("multi") ? Math.min(targetIndex, overlayPages - 1) : 0 }; }
    if (options.operation === "unpack_files" || options.operation === "burst") {
      const files = options.operation === "burst" ? retainedBurst(document, storage, options, counts.get(primary)!, signal) : retainedUnpack(document, storage, options.outputTarget ?? ".", inputs.keys(), signal);
      for await (const file of files) {
        await confirmOutput(file.path);
        try { await publish(context, resolvePath(context.cwd, file.path), file.chunks); }
        catch (error) {
          signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
          return await diagnostic(`Error: Failed to open output file '${file.path}': ${error.code}.\n`);
        }
      }
      return { exitCode: 0 };
    }
    if (options.operation === "cat" || options.operation === "shuffle") {
      assembled = await assembleRetainedPdftk(document, storage, options, counts, handles, async input => PdfRetainedDocument.open(inputs.get(input.file)!, storage, { signal, recovery: "repair", ...(input.password ? { password: input.password } : {}) }), signal);
    }
    if (options.operation === "dump_data" || options.operation === "dump_data_utf8") {
      const info = await document.lookup(document.crossReference.infoRef ?? dictGet(document.crossReference.trailer, "Info"));
      if (info?.value.kind !== "dict") await writeBytes(context.stderr, new TextEncoder().encode("Warning: no info dictionary found\n"), signal);
    }
    output = await PdfFileSource.fromStream(context.fs, storage.directory, (["output", "rotate", "attach_files", "stamp", "multistamp", "background", "multibackground", "update_info", "update_info_utf8", "cat", "shuffle", "fill_form", "flatten"].includes(options.operation) ? retainedOutput(assembled?.document ?? document, storage, options, selectedId, signal, new Map([...handles].map(([handle, input]) => [handle, { pageCount: counts.get(input)! }])), counts.get(primary), attachments(), attachmentPage, overlayDocument ? [{ source: overlayDocument, mode: options.operation.includes("background") ? "underlay" : "overlay", preserveStreams: true, pages: stampPages() }] : undefined, infoSource ? { updates: retainedInfoUpdates(infoSource.stream(0, infoSource.size, signal), signal, storage, options.operation === "update_info_utf8"), useUpdatedId: idInput === primary } : undefined, formSource) : options.operation === "generate_fdf" ? retainedFdf(document, storage, signal) : options.operation === "dump_data_fields" || options.operation === "dump_data_fields_utf8" ? retainedFieldReport(document, options.operation.endsWith("_utf8"), signal, memoryBudget) : retainedInspectionReport(document, storage, options.operation.endsWith("_utf8"), signal, options.operation === "dump_data" || options.operation === "dump_data_utf8" ? "document" : "annotations")), { ...(memoryBudget ? { memoryBudget } : {}), signal });
    const destination = options.outputTarget;
    if (!destination || destination === "-") for await (const bytes of output.stream(0, output.size, signal)) await writeBytes(context.stdout, bytes, signal);
    else {
      await confirmOutput(destination);
      try { await publish(context, resolvePath(context.cwd, destination), output.stream(0, output.size, signal)); }
      catch (error) {
        signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
        return await diagnostic(`Error: Failed to open output file '${destination}': ${error.code}.\n`);
      }
    }
    return { exitCode: 0 };
  } catch (error) {
    failed = true;
    signal.throwIfAborted();
    if (options.operation !== "fill_form" || !(error instanceof PdfError) || (error.code !== "E_CAPABILITY" && error.code !== "E_PARSE")) throw error;
    return await diagnostic(`Error: ${error.message}\n`);
  }
  finally {
    const results = await Promise.allSettled([assembled?.close(), document?.close(), overlayDocument?.close(), output?.close(), ...[...inputs.values()].map(source => source?.close())]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}
