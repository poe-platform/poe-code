import { qpdfJsonAttachment } from "./json-attachments.js";
import { qpdfJsonEncryption } from "./json-encryption.js";
import { qpdfJsonField } from "./json-acroform.js";
import { qpdfJsonOutlines } from "./json-outlines.js";
import { qpdfJsonPage } from "./json-pages.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { canDecodePdfFilters, PdfError, PdfFileSource, PdfMutableObjectStore, PdfStagedOutputs, cosArray, cosName, cosNumber, cosString, decodePdfString, dictDelete, dictGet, type PdfCosDict, type PdfCosNode, type PdfIndexStorage, type PdfRetainedDocument } from "@poe-code/pdf-ast";
import { retainedAttachments } from "./attachments.js";
import { qpdfObjectOrder } from "./object-order.js";
import { base64Parts, cosJson, jsonChunks, jsonRecord, type JsonValue } from "./json-output.js";

export interface QpdfJsonOptions {
  showEncryptionKey?: boolean;
  jsonVersion: number | undefined;
  jsonOutput: boolean;
  jsonKeys: readonly string[];
  jsonObjectSelectors: readonly ({ kind: "trailer" } | { kind: "obj"; objNum: number; genNum: number })[];
  jsonStreamDataMode: "none" | "inline" | "file";
  decodeLevel: "none" | "generalized" | "specialized" | "all";
  jsonStreamPrefix: string | undefined;
  outputFile: string | undefined;
}

/** Produce both JSON and auxiliary decoded streams before publishing any byte. */
export async function createQpdfJson(sourceDocument: PdfRetainedDocument, document: PdfRetainedDocument, source: PdfFileSource, storage: PdfIndexStorage,
  options: QpdfJsonOptions, inputNames: Iterable<string>, maxOutputBytes: number, signal: AbortSignal): Promise<{ json: PdfFileSource; files: PdfStagedOutputs; close(): Promise<void> }> {
  const pages = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const pageBase = pages.allocate(0);
  let objectJson: PdfFileSource | undefined;
  const summaries: PdfFileSource[] = [];
  let count = 0, maximum = 0, originalMaximum = 0, json: PdfFileSource | undefined, files: PdfStagedOutputs | undefined, closing: Promise<void> | undefined;
  const prefix = `${options.jsonStreamPrefix || options.outputFile}-`;
  function close() {
    return closing ??= (async () => {
      const results = await Promise.allSettled([...summaries.map(source => source.close()), objectJson?.close(), json?.close(), files?.close(), pages.close()]);
      for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
    })();
  }
  const include = (key: string) => !options.jsonKeys.length || options.jsonKeys.includes(key);
  const includeObjects = include(options.jsonVersion === 1 ? "objects" : "qpdf");
  const selected = (number: number, generation: number) => !options.jsonObjectSelectors.length || options.jsonObjectSelectors.some(item => item.kind === "obj" && item.objNum === number && item.genNum === generation);
  async function* objects() {
    for await (const number of qpdfObjectOrder(sourceDocument, source, storage, signal)) {
      const entry = await sourceDocument.crossReference.index.get(number, signal);
      const object = await document.objects.get(number, entry?.generationNumber ?? 0); if (object) yield object;
    }
    for await (const entry of document.crossReference.index.entries(signal)) if (entry.objectNumber > originalMaximum) {
      const object = await document.objects.get(entry.objectNumber, entry.generationNumber ?? 0); if (object) yield object;
    }
  }
  async function decodeOptions(dict: PdfCosNode) {
    const filter = dict.kind === "dict" ? (await document.lookup(dictGet(dict, "Filter")))?.value : undefined;
    const filters = await Promise.all((filter?.kind === "array" ? filter.items : filter ? [filter] : []).map(async item => (await document.lookup(item))?.value));
    return { raw: !canDecodePdfFilters(filters, options.decodeLevel), ...(options.decodeLevel === "all" ? { jpegStorage: storage } : {}) };
  }
  async function* objectEntries(): AsyncGenerator<readonly [string, JsonValue]> {
    for await (let object of objects()) {
      signal.throwIfAborted(); if (!selected(object.objectNumber, object.generationNumber)) continue;
      const type = object.value.kind === "dict" && dictGet(object.value, "Type");
      if (type && type.kind === "name" && type.decoded === "Page" && object.value.kind === "dict") {
        // Editing recovers page inheritance for rendering. JSON keeps the
        // original structural parent, including an absent or dangling one.
        const original = await sourceDocument.objects.get(object.objectNumber, object.generationNumber);
        const parent = original?.value.kind === "dict" ? dictGet(original.value, "Parent") : undefined;
        object = { ...object, value: { ...object.value, entries: object.value.entries.flatMap(entry => entry.key.decoded !== "Parent" ? [entry] : parent ? [{ ...entry, value: parent }] : []) } };
      }
      if (options.jsonVersion === 1) {
        // Edited streams retain encoded ranges even before a writer adds /Length.
        const value = object.stream && object.value.kind === "dict" && !dictGet(object.value, "Length")
          ? { ...object.value, entries: [...object.value.entries, { key: cosName("Length"), value: cosNumber(object.stream.end - object.stream.start) }] }
          : object.value;
        yield [`${object.objectNumber} ${object.generationNumber} R`, cosJson(value, storage, signal, 1)];
        continue;
      }
      let value: JsonValue;
      if (object.stream) {
        const decoding = await decodeOptions(object.value);
        const dict = object.value.kind === "dict" ? { ...object.value, entries: [...object.value.entries] } : object.value;
        if (dict.kind === "dict" && options.jsonStreamDataMode !== "none") {
          dictDelete(dict, "Length");
          if (!decoding.raw) {
            dictDelete(dict, "Filter");
            dictDelete(dict, "DecodeParms");
          }
        }
        const stream: Record<string, JsonValue> = { dict: cosJson(dict, storage, signal) };
        if (options.jsonStreamDataMode === "inline") stream.data = { kind: "text", parts: base64Parts(document.objects.decodeStream(object.objectNumber, object.generationNumber, decoding), signal) };
        else if (options.jsonStreamDataMode === "file") stream.datafile = `${prefix}${object.objectNumber}`;
        value = jsonRecord({ stream: jsonRecord(stream) });
      } else value = jsonRecord({ value: cosJson(object.value, storage, signal) });
      yield [`obj:${object.objectNumber} ${object.generationNumber} R`, value];
    }
    if (!options.jsonObjectSelectors.length || options.jsonObjectSelectors.some(item => item.kind === "trailer")) yield ["trailer", options.jsonVersion === 1 ? cosJson(sourceDocument.crossReference.trailer, storage, signal, 1) : jsonRecord({ value: {
      kind: "object",
      entries: sourceDocument.crossReference.trailer.entries.map(({ key, value }) => [
        `/${key.decoded}`,
        key.decoded === "ID" && value.kind === "array"
          ? { kind: "array", values: value.items.map(item => item.kind === "string" ? `b:${Array.from(item.bytes, byte => byte.toString(16).padStart(2, "0")).join("")}` : cosJson(item, storage, signal)) }
          : cosJson(value, storage, signal)
      ] as const)
    } })];
  }
  async function* objectInfoEntries(): AsyncGenerator<readonly [string, JsonValue]> {
    for await (const object of objects()) {
      if (!selected(object.objectNumber, object.generationNumber)) continue;
      const dict = object.stream && object.value.kind === "dict" ? object.value : undefined;
      const filter = dict && (await document.lookup(dictGet(dict, "Filter")))?.value, length = dict && (await document.lookup(dictGet(dict, "Length")))?.value;
      yield [`${object.objectNumber} ${object.generationNumber} R`, jsonRecord({ stream: jsonRecord({
        filter: filter ? cosJson(filter, storage, signal) : null, is: Boolean(dict),
        length: length ? cosJson(length, storage, signal) : object.stream ? object.stream.end - object.stream.start : null
      }) })];
    }
  }
  async function* pageValues(): AsyncGenerator<JsonValue> {
    const root = (await document.lookup(document.crossReference.rootRef))?.value;
    let index = 0;
    for await (const page of document.pages()) {
      const steps = qpdfJsonPage(page.dict, page.reference!, index++, root?.kind === "dict" ? root : undefined, options.jsonVersion ?? 2);
      let step = steps.next();
      while (!step.done) { signal.throwIfAborted(); step = steps.next((await document.lookup(step.value))?.value); }
      yield step.value;
    }
  }
  async function* outlines(): AsyncGenerator<JsonValue> {
    const positions = new Map<string, number>();
    for (let index = 0; index < count; index++) {
      const bytes = await pages.read(pageBase + index * 16, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      positions.set(`${view.getFloat64(0)} ${view.getFloat64(8)} R`, index + 1);
    }
    const root = (await document.lookup(document.crossReference.rootRef))?.value;
    const steps = qpdfJsonOutlines(root?.kind === "dict" ? root : undefined, positions, options.jsonVersion ?? 2);
    let step = steps.next();
    while (!step.done) { signal.throwIfAborted(); step = steps.next((await document.lookup(step.value))?.value); }
    yield* step.value;
  }

  async function* labels(): AsyncGenerator<JsonValue> {
    for await (const { index, start, prefix, style } of document.pageLabels()) yield jsonRecord({
      index,
      label: jsonRecord({
        "/St": start,
        ...(prefix === undefined ? {} : { "/P": `${options.jsonVersion === 1 ? "" : "u:"}${prefix}` }),
        ...(style === undefined ? {} : { "/S": `/${style}` })
      })
    });
  }
  async function* fields(form: PdfCosDict): AsyncGenerator<JsonValue> {
    let index = 0;
    for await (const page of document.pages()) {
      index++;
      const annotations = (await document.lookup(dictGet(page.dict, "Annots")))?.value;
      if (annotations?.kind !== "array") continue;
      for (const annotation of annotations.items) {
        const steps = qpdfJsonField(annotation, index, form, options.jsonVersion ?? 2);
        let step = steps.next();
        while (!step.done) { signal.throwIfAborted(); step = steps.next((await document.lookup(step.value))?.value); }
        if (step.value !== null) yield step.value;
      }
    }
  }
  async function* attachments(): AsyncGenerator<readonly [string, JsonValue]> {
    const values = new PdfMutableObjectStore(storage, { signal }), backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal }), numeric = new IntegerTable(backing);
    let failed = false;
    const integerKey = (key: string) => { const value = Number(key); return Number.isInteger(value) && value >= 0 && value < 4294967295 && String(value) === key ? value : undefined; };
    async function row(number: number): Promise<readonly [string, JsonValue]> {
      const node = (await values.get(number))!.value;
      if (node.kind !== "array" || node.items[0]?.kind !== "string" || !node.items[1]) throw new Error("Invalid JSON attachment record");
      const steps = qpdfJsonAttachment(node.items[1]);
      let step = steps.next();
      while (!step.done) step = steps.next((await document.lookup(step.value))?.value);
      return [decodePdfString(node.items[0]), step.value];
    }
    try {
      for await (const attachment of retainedAttachments(document, storage, signal)) {
        for await (const ignored of document.objects.decodeStream(attachment.reference.objectNumber, attachment.reference.generationNumber)) void ignored;
        // Assignment to this key on the compatibility object's prototype setter
        // creates no enumerable property.
        if (attachment.key === "__proto__") continue;
        const ref = await values.allocate(cosArray([cosString(attachment.key), attachment.filespec])), key = integerKey(attachment.key);
        if (key !== undefined) await numeric.set(BigInt(key), BigInt(ref.objectNumber));
      }
      for await (const [, number] of numeric.entries()) yield await row(Number(number));
      for await (const object of values.objects()) { const entry = await row(object.objectNumber); if (integerKey(entry[0]) === undefined) yield entry; }
    } catch (error) { failed = true; throw error; }
    finally { const results = await Promise.allSettled([values.close(), backing.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
  }
  try {
    for await (const entry of sourceDocument.crossReference.index.entries(signal)) if (entry.type !== "free") originalMaximum = Math.max(originalMaximum, entry.objectNumber);
    for await (const entry of document.crossReference.index.entries(signal)) maximum = Math.max(maximum, entry.objectNumber);
    for await (const page of document.pages()) {
      const bytes = new Uint8Array(16), view = new DataView(bytes.buffer); view.setFloat64(0, page.reference!.objectNumber); view.setFloat64(8, page.reference!.generationNumber);
      await pages.write(pages.allocate(16), bytes); count++;
    }
    async function* fileEntries() {
      for (const name of inputNames) {
        if (name === options.outputFile && name !== "-") { yield { name, chunks: [] }; continue; }
        if (options.jsonVersion === 1 || !includeObjects || options.jsonStreamDataMode !== "file" || !name.startsWith(prefix)) continue;
        const number = Number(name.slice(prefix.length));
        if (!Number.isSafeInteger(number) || number < 1 || String(number) !== name.slice(prefix.length)) continue;
        const entry = await document.crossReference.index.get(number, signal);
        if (!entry || !selected(number, entry.generationNumber ?? 0)) continue;
        if ((await document.objects.get(number, entry.generationNumber ?? 0))?.stream) yield { name, chunks: [] };
      }
      if (options.jsonVersion === 1 || !includeObjects || options.jsonStreamDataMode !== "file") return;
      for await (const object of objects()) if (object.stream && selected(object.objectNumber, object.generationNumber)) {
        async function* admitted() {
          let size = 0;
          for await (const bytes of document.objects.decodeStream(object.objectNumber, object.generationNumber, await decodeOptions(object.value))) {
            if (bytes.length > maxOutputBytes - size) throw new RangeError("Output byte limit exceeded"); size += bytes.length; yield bytes;
          }
        }
        yield { name: `${prefix}${object.objectNumber}`, chunks: admitted() };
      }
    }
    files = await PdfStagedOutputs.create(storage, fileEntries(), { signal, maxNameChars: Infinity });
    // Buffered JSON visits/decode-validates objects before summaries. Retain
    // formatted object bytes so later metadata can precede them in the output.
    if (includeObjects) objectJson = await PdfFileSource.fromStream(storage.fs, storage.directory, jsonChunks({ kind: "object", entries: objectEntries() }, signal), { signal, maxInputBytes: maxOutputBytes });
    const objectValue: JsonValue = objectJson ? { kind: "formatted", chunks: objectJson.stream(0, objectJson.size, signal) } : jsonRecord({});
    async function summary(value: JsonValue): Promise<JsonValue> {
      const source = await PdfFileSource.fromStream(storage.fs, storage.directory, jsonChunks(value, signal), { signal, maxInputBytes: maxOutputBytes });
      summaries.push(source); return { kind: "formatted", chunks: source.stream(0, source.size, signal) };
    }
    const attachmentValue = include("attachments") ? await summary({ kind: "object", entries: attachments() }) : jsonRecord({});
    const root = (await document.lookup(document.crossReference.rootRef))?.value;
    const form = root?.kind === "dict" ? (await document.lookup(dictGet(root, "AcroForm")))?.value : undefined;
    const appearances = form?.kind === "dict" ? (await document.lookup(dictGet(form, "NeedAppearances")))?.value : undefined;
    const fieldValue = await summary({ kind: "array", values: include("acroform") && form?.kind === "dict" ? fields(form) : [] });
    const outlineValue = await summary({ kind: "array", values: include("outlines") ? outlines() : [] });
    const labelValue = await summary({ kind: "array", values: include("pagelabels") ? labels() : [] });
    const encryption = qpdfJsonEncryption(sourceDocument.encryption, options.jsonVersion ?? 2, options.showEncryptionKey);
    const metadata: Record<string, JsonValue> = {
      pages: include("pages") ? { kind: "array", values: pageValues() } : count,
      pagelabels: labelValue, outlines: outlineValue,
      acroform: jsonRecord({ hasacroform: form?.kind === "dict", needappearances: appearances?.kind === "boolean" ? appearances.value : false, fields: fieldValue }),
      encrypt: jsonRecord({ ...encryption, capabilities: jsonRecord(encryption.capabilities), parameters: jsonRecord(encryption.parameters) }), attachments: attachmentValue,
    };
    const sections: Record<string, JsonValue> = { ...metadata, objects: objectValue,
      objectinfo: { kind: "object", entries: objectInfoEntries() },
      qpdf: { kind: "array", values: [jsonRecord({ jsonversion: 2, pdfversion: document.crossReference.version, pushedinheritedpageresources: false,
        calledgetallpages: ["pages", "pagelabels", "acroform", "outlines"].some(include), maxobjectid: maximum }), objectValue] }
    };
    const selectedPayload: Record<string, JsonValue> = options.jsonOutput ? {} : { version: options.jsonVersion ?? 2, parameters: jsonRecord({ decodelevel: options.decodeLevel }) };
    for (const key of options.jsonKeys.length ? options.jsonKeys : ["pages", "pagelabels", "acroform", "attachments", "encrypt", "outlines", ...(options.jsonVersion === 1 ? ["objects", "objectinfo"] : ["qpdf"])]) selectedPayload[key] = sections[key]!;
    json = await PdfFileSource.fromStream(storage.fs, storage.directory, jsonChunks(jsonRecord(selectedPayload), signal), { signal, maxInputBytes: maxOutputBytes });
    let total = json.size;
    for await (const entry of files.entries()) {
      if (entry.name === options.outputFile && options.outputFile !== "-") continue;
      if (entry.size > maxOutputBytes - total) throw new RangeError("Output byte limit exceeded"); total += entry.size;
    }
    return { json, files, close };
  } catch (error) {
    await close().catch(() => {});
    if (error instanceof PdfError && error.message.startsWith("Unsupported streaming PDF filter: ")) throw new PdfError(error.code, `Unsupported PDF filter: ${error.message.slice("Unsupported streaming PDF filter: ".length)}`);
    throw error;
  }
}
