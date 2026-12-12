import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfError, PdfMutableObjectStore, PdfNameIndex, decodePdfString, dictGet, type PdfCosDict, type PdfCosNode, type PdfIndexStorage, type PdfRetainedDocument, type PdfCosRef } from "@poe-code/pdf-ast";
import { encodeDisplayParts } from "./display.js";

export class QpdfMissingAttachment extends Error {
  constructor(key: string) { super(`qpdf: attachment ${key} not found\n`); }
}

export function emptyAttachmentTreeWarning(names: PdfCosNode | undefined, kids: PdfCosNode | undefined, inputName: string): string | undefined {
  if (names?.kind === "array" || kids?.kind !== "array" || kids.items.length) return undefined;
  // Native qpdf reports this empty branch twice. Keep both occurrences together
  // so the shared warning collector does not deduplicate them.
  return `WARNING: ${inputName} (Name/Number tree node): name/number tree node has neither non-empty /Names nor /Kids\n`.repeat(2);
}

/** Match qpdf's key-based collection, including root AF and page annotations.
 * Traversal frames and membership live on caller storage; output is consumed
 * into publication staging so a later decoding failure cannot leak a prefix. */
export async function* retainedAttachments(document: PdfRetainedDocument, storage: PdfIndexStorage,
  signal: AbortSignal): AsyncGenerator<{ key: string; filename: string; reference: PdfCosRef; filespec: PdfCosNode }> {
  const values = new PdfMutableObjectStore(storage, { signal }), names = new PdfNameIndex(storage, Infinity, signal);
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const visited = new IntegerTable(backing), accepted = new IntegerTable(backing);
  let failed = false, top = -1, work = 0;
  async function dictionary(node: PdfCosNode | undefined): Promise<PdfCosDict | undefined> {
    const resolved = await document.lookup(node);
    return resolved?.value.kind === "dict" && !resolved.stream ? resolved.value : undefined;
  }
  async function* specifications(): AsyncGenerator<{ node: PdfCosNode; fallback: string }> {
    const root = await dictionary(document.crossReference.rootRef), nameRoot = await dictionary(root && dictGet(root, "Names"));
    let node = nameRoot && dictGet(nameRoot, "EmbeddedFiles");
    for (;;) {
      signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      const dict = await dictionary(node);
      if (dict) {
        const entries = (await document.lookup(dictGet(dict, "Names")))?.value;
        if (entries?.kind === "array") for (let index = 0; index + 1 < entries.items.length; index += 2) {
          const label = (await document.lookup(entries.items[index]))?.value;
          yield { node: entries.items[index + 1]!, fallback: label?.kind === "string" ? decodePdfString(label) : `att_${index}` };
        }
        const kids = (await document.lookup(dictGet(dict, "Kids")))?.value;
        if (kids?.kind === "array" && kids.items.length) {
          const ref = await values.allocate(kids), bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
          view.setFloat64(0, top); view.setFloat64(8, ref.objectNumber);
          const position = backing.allocate(24); await backing.write(position, bytes); top = position;
        }
      }
      node = undefined;
      while (top >= 0) {
        const bytes = await backing.read(top, 24), frame = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const kids = (await values.get(frame.getFloat64(8)))!.value;
        if (kids.kind !== "array") throw new Error("Invalid retained attachment traversal frame");
        const index = frame.getFloat64(16), child = kids.items[index];
        if (!child) { top = frame.getFloat64(0); continue; }
        frame.setFloat64(16, index + 1); await backing.write(top, bytes);
        if (child.kind === "ref") {
          if (await visited.get(BigInt(child.objectNumber)) !== undefined) continue;
          await visited.set(BigInt(child.objectNumber), 1n);
        }
        node = child; break;
      }
      if (!node) break;
    }
    const associated = (await document.lookup(root && dictGet(root, "AF")))?.value;
    if (associated?.kind === "array") for (const item of associated.items) yield { node: item, fallback: "" };
    for await (const page of document.pages()) {
      const annotations = (await document.lookup(dictGet(page.dict, "Annots")))?.value;
      if (annotations?.kind !== "array") continue;
      for (const item of annotations.items) {
        const annotation = await dictionary(item), subtype = annotation && dictGet(annotation, "Subtype");
        if (subtype?.kind !== "name" || subtype.decoded !== "FileAttachment") continue;
        const file = dictGet(annotation!, "FS"); if (file) yield { node: file, fallback: "" };
      }
    }
  }
  try {
    for await (const spec of specifications()) {
      const dict = await dictionary(spec.node); if (!dict) continue;
      const filenameNode = (await document.lookup(dictGet(dict, "UF") ?? dictGet(dict, "F")))?.value;
      const filename = filenameNode?.kind === "string" ? decodePdfString(filenameNode) : spec.fallback, name = spec.fallback || filename;
      const identity = (await names.intern(name)).index;
      if (await accepted.get(BigInt(identity)) !== undefined) continue;
      const embedded = await dictionary(dictGet(dict, "EF"));
      const stream = embedded && await document.lookup(dictGet(embedded, "UF") ?? dictGet(embedded, "F") ?? dictGet(embedded, "DOS") ?? dictGet(embedded, "Mac") ?? dictGet(embedded, "Unix"));
      if (!stream?.stream || !stream.reference) continue;
      await accepted.set(BigInt(identity), 1n);
      yield { key: name, filename, reference: stream.reference, filespec: spec.node };
    }
  } catch (error) {
    failed = true;
    if (error instanceof PdfError && error.message.startsWith("Unsupported streaming PDF filter: ")) {
      throw new PdfError(error.code, `Unsupported PDF filter: ${error.message.slice("Unsupported streaming PDF filter: ".length)}`);
    }
    throw error;
  }
  finally {
    const results = await Promise.allSettled([values.close(), names.close(), backing.close()]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}

/** Shared native text formatting for synchronous and retained COS readers. */
export function* attachmentDetails(filespec: PdfCosNode): Generator<PdfCosNode | string | undefined, void, PdfCosNode | undefined> {
  const text = (node: PdfCosNode | undefined) => node?.kind === "string" ? decodePdfString(node) : "";
  function* dictionary(node: PdfCosNode | undefined): Generator<PdfCosNode | undefined, PdfCosDict | undefined, PdfCosNode | undefined> {
    const value = yield node; return value?.kind === "stream" ? value.dict : value?.kind === "dict" ? value : undefined;
  }
  const spec = yield* dictionary(filespec);
  if (!spec) return;
  const description = text(yield dictGet(spec, "Desc"));
  if (description) yield `\n  description: ${description}`;
  let preferred = "";
  for (const key of ["UF", "F", "DOS", "Mac", "Unix"]) {
    const name = yield dictGet(spec, key);
    if (name?.kind === "string") { preferred = text(name); break; }
  }
  yield `\n  preferred name: ${preferred}\n  all names:`;
  for (const key of ["DOS", "F", "Mac", "UF", "Unix"]) {
    const name = yield dictGet(spec, key);
    if (name?.kind === "string") yield `\n    /${key} -> ${text(name)}`;
  }
  yield "\n  all data streams:";
  const embedded = yield* dictionary(dictGet(spec, "EF"));
  for (const key of ["DOS", "F", "Mac", "UF", "Unix"]) {
    const ref = embedded && dictGet(embedded, key), stream = yield* dictionary(ref);
    if (!stream) continue;
    yield `\n    /${key} -> ${ref?.kind === "ref" ? `${ref.objectNumber},${ref.generationNumber}` : "0,0"}`;
    const params = yield* dictionary(dictGet(stream, "Params"));
    const creationDate = text(yield params && dictGet(params, "CreationDate"));
    const modificationDate = text(yield params && dictGet(params, "ModDate"));
    const subtype = yield dictGet(stream, "Subtype"), checksum = yield params && dictGet(params, "CheckSum");
    yield `\n      creation date: ${creationDate}\n      modification date: ${modificationDate}`;
    yield `\n      mime type: ${subtype?.kind === "name" ? subtype.decoded : ""}`;
    yield `\n      checksum: ${checksum?.kind === "string" ? Array.from(checksum.bytes, byte => byte.toString(16).padStart(2, "0")).join("") : ""}`;
  }
}

export async function* attachmentChunks(document: PdfRetainedDocument, storage: PdfIndexStorage, key: string | undefined,
  signal: AbortSignal, inputName: string, verbose: boolean, warnings: Set<string>): AsyncGenerator<Uint8Array> {
  let found = false, hasAttachments = false;
  try {
    for await (const attachment of retainedAttachments(document, storage, signal)) {
      hasAttachments = true;
      const selected = key !== undefined && !found && attachment.key === key;
      if (selected) found = true;
      for await (const bytes of document.objects.decodeStream(attachment.reference.objectNumber, attachment.reference.generationNumber)) {
        signal.throwIfAborted(); if (selected) yield bytes;
      }
      if (key === undefined) {
        yield* encodeDisplayParts([attachment.key, " -> ", `${attachment.reference.objectNumber},${attachment.reference.generationNumber}`], signal);
        if (verbose) {
          const details = attachmentDetails(attachment.filespec);
          let step = details.next();
          while (!step.done) {
            signal.throwIfAborted();
            if (typeof step.value === "string") { yield* encodeDisplayParts([step.value], signal); step = details.next(undefined); }
            else step = details.next((await document.lookup(step.value))?.value);
          }
        }
        yield* encodeDisplayParts(["\n"], signal);
      }
    }
    if (key !== undefined && !found) throw new QpdfMissingAttachment(key);
    if (key === undefined && !hasAttachments) {
      const root = (await document.lookup(document.crossReference.rootRef))?.value;
      const names = (await document.lookup(root?.kind === "dict" ? dictGet(root, "Names") : undefined))?.value;
      const tree = await document.lookup(names?.kind === "dict" ? dictGet(names, "EmbeddedFiles") : undefined);
      if (tree?.value.kind !== "dict" || tree.stream) yield* encodeDisplayParts([inputName, " has no embedded files\n"], signal);
      else {
        const warning = emptyAttachmentTreeWarning((await document.lookup(dictGet(tree.value, "Names")))?.value,
          (await document.lookup(dictGet(tree.value, "Kids")))?.value, inputName);
        if (warning) warnings.add(warning);
      }
    }
  } catch (error) {
    if (error instanceof PdfError && error.message.startsWith("Unsupported streaming PDF filter: ")) {
      throw new PdfError(error.code, `Unsupported PDF filter: ${error.message.slice("Unsupported streaming PDF filter: ".length)}`);
    }
    throw error;
  }
}
