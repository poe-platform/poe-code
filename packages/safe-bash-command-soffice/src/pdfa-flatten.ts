import { cosDict, cosStream, cosName, cosNumber, cosRef, dictDelete, dictGet, dictSet, parseContentOperators, parseContentRangeOperators, PdfFileSource, PdfRetainedDocument, renderRetainedPagePixels, retainedCosObjects, serializeCosNodeBytes, serializeRetainedCosDocumentChunks, type PdfContentOperator, type PdfCosDict, type PdfCosNode, type PdfDocument, type PdfRetainedOutputObject } from "@poe-code/pdf-ast";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { resolvePath } from "@poe-code/safe-fs/core";
import type { RetainedSofficeContext } from "./retained-input.js";

const encode = (value: string) => new TextEncoder().encode(value);

export function needsPdfaFlattening(value: PdfCosNode): boolean {
  if (value.kind === "stream") return needsPdfaFlattening(value.dict);
  if (value.kind !== "dict") return false;
  return value.entries.some(({key, value}) => key.decoded === "SMask" && !(value.kind === "name" && value.decoded === "None")
    || ["ca", "CA"].includes(key.decoded) && value.kind === "number" && value.value !== 1
    || key.decoded === "ColorSpace" && value.kind === "name" && value.decoded === "DeviceCMYK"
    || key.decoded === "Group" && value.kind === "dict" && dictGet(value, "S")?.kind === "name");
}

/** Keep selectable text, positions and paragraph tags behind the flattened paint. */
function* invisibleText(command: PdfContentOperator): Generator<Uint8Array> {
  if (command.operator === "BT") {yield encode("BT\n3 Tr\n"); return;}
  if (!["q", "Q", "cm", "ET", "Tf", "Tm", "Td", "TD", "T*", "TL", "Tc", "Tw", "Tz", "Ts", "Tj", "TJ", "'", '"', "BMC", "BDC", "EMC", "MP", "DP"].includes(command.operator)) return;
  for (const operand of command.operands) {yield serializeCosNodeBytes(operand); yield encode(" ");}
  yield encode(command.operator + "\n");
}

/** PDF/A annotation flags apply even to links without appearance streams. */
export function pdfaDictionary(value: PdfCosNode, flattened = false): void {
  if (value.kind === "stream") {pdfaDictionary(value.dict, flattened); return;}
  if (value.kind === "array") {for (const item of value.items) pdfaDictionary(item, flattened); return;}
  if (value.kind !== "dict") return;
  const type = dictGet(value, "Type");
  if (type?.kind === "name" && type.decoded === "Annot") dictSet(value, "F", cosNumber(4));
  if (flattened) for (const key of ["SMask", "Group", "ca", "CA", "BM"]) dictDelete(value, key);
  for (const entry of value.entries) pdfaDictionary(entry.value, flattened);
}

/** Only documents containing transparency or CMYK need raster flattening. */
export function flattenPdfa(pdf: PdfDocument): void {
  if (![...pdf.cos.objects.values()].some(object => needsPdfaFlattening(object.value))) return;
  // Writer also paints text inside Form XObjects. Retain invisible copies with
  // their own font resources; removing Do operators loses searchable text.
  function textContent(bytes: Uint8Array, resources: PdfCosDict, depth = 0): Uint8Array {
    if (depth > 32) throw new RangeError("PDF/A form nesting limit exceeded");
    const pieces: Uint8Array[] = [], xobjects = pdf.cos.resolveDict(dictGet(resources, "XObject"));
    const retainedForms = cosDict({});
    for (const command of parseContentOperators(bytes)) {
      if (command.operator !== "Do") {pieces.push(...invisibleText(command)); continue;}
      const name = command.operands[0];
      if (name?.kind !== "name" || !xobjects) continue;
      const form = pdf.cos.resolve(dictGet(xobjects, name.decoded));
      if (form?.kind !== "stream") continue;
      const subtype = dictGet(form.dict, "Subtype");
      if (subtype?.kind !== "name" || subtype.decoded !== "Form") continue;
      if (!dictGet(retainedForms, name.decoded)) {
        const dictionary = cosDict([...form.dict.entries]);
        const formResources = cosDict([...(pdf.cos.resolveDict(dictGet(form.dict, "Resources")) ?? resources).entries]);
        const content = textContent(pdf.cos.decodeStream(form), formResources, depth + 1);
        dictSet(dictionary, "Resources", formResources);
        dictDelete(dictionary, "Filter"); dictDelete(dictionary, "DecodeParms");
        dictSet(retainedForms, name.decoded, pdf.cos.allocateObject(cosStream(dictionary, content)));
      }
      pieces.push(serializeCosNodeBytes(name), encode(" Do\n"));
    }
    dictSet(resources, "XObject", retainedForms);
    const output = new Uint8Array(pieces.reduce((size, piece) => size + piece.length, 0));
    let offset = 0;
    for (const piece of pieces) {output.set(piece, offset); offset += piece.length;}
    return output;
  }
  for (const page of pdf.getPages()) {
    const resources = pdf.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
    const effects = ["XObject", "ExtGState"].flatMap(key => pdf.cos.resolveDict(dictGet(resources, key))?.entries ?? []);
    if (!needsPdfaFlattening(page.pageDict) && !effects.some(entry => {
      const value = pdf.cos.resolve(entry.value);
      return value && needsPdfaFlattening(value);
    })) continue;
    const raster = pdf.embedPng(page.renderToPng({scale: 2, hideAnnotations: true}));
    const pieces: Uint8Array[] = [encode(`q\n${page.width} 0 0 ${page.height} 0 0 cm\n/PdfaRaster Do\nQ\n`)];
    const textResources = cosDict([...resources.entries]);
    pieces.push(textContent(page.getRawContentStream(), textResources));
    const xobjects = pdf.cos.resolveDict(dictGet(textResources, "XObject"))!;
    dictSet(xobjects, "PdfaRaster", raster.xobjectRef);
    const content = new Uint8Array(pieces.reduce((size, part) => size + part.length, 0));
    let offset = 0;
    for (const part of pieces) {content.set(part, offset); offset += part.length;}
    dictSet(page.pageDict, "Resources", textResources);
    page.setRawContentStream(content);
  }
  for (const object of pdf.cos.objects.values()) pdfaDictionary(object.value, true);
}

/** Tile rasterization, source text, and replacement objects stay in caller storage. */
export async function* finalizeRetainedPdfa(input: AsyncIterable<Uint8Array>, storage: PagedStorage, context: RetainedSofficeContext, part: 1 | 2 | 3): AsyncGenerator<Uint8Array> {
  const {signal} = context, backing = {fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || context.cwd)};
  const source = await PdfFileSource.fromStream(backing.fs, backing.directory, input, {signal, chunkBytes: 16384});
  let document: PdfRetainedDocument | undefined;
  try {
    document = await PdfRetainedDocument.open(source, backing, {signal, chunkBytes: 16384});
    const doc = document, replaced = new IntegerTable(storage);
    let next = 1;
    for await (const entry of doc.crossReference.index.entries(signal)) next = Math.max(next, entry.objectNumber + 1);
    async function* objects(): AsyncGenerator<PdfRetainedOutputObject> {
      if (part === 1) for await (const page of doc.pages()) {
        signal.throwIfAborted();
        const attributes = await page.attributes();
        let flatten = needsPdfaFlattening(page.dict);
        for (const key of ["XObject", "ExtGState"]) {
          const resources = (await doc.lookup(dictGet(attributes.resources, key)))?.value;
          if (resources?.kind === "dict") for (const entry of resources.entries) {
            const value = (await doc.lookup(entry.value))?.value;
            if (value && needsPdfaFlattening(value)) flatten = true;
          }
        }
        if (!flatten) continue;
        const imageNumber = next++, contentNumber = next++;
        const raster = await renderRetainedPagePixels(page, backing, {signal, scale: 2, chunkBytes: 16384, imageStorage: storage, maxPixelWorkingBytes: 1024 * 1024});
        async function* rgb() {
          for await (const rgba of raster.pixels) {
            signal.throwIfAborted();
            const bytes = new Uint8Array(rgba.length / 4 * 3);
            for (let from = 0, to = 0; from < rgba.length; from += 4, to += 3) bytes.set(rgba.subarray(from, from + 3), to);
            yield bytes;
          }
        }
        // CompressionStream is portable to browsers/workerd and retains no page bitmap.
        const iterator = rgb();
        const compressed = new ReadableStream<BufferSource>({
          async pull(controller) {try {const item = await iterator.next(); if (item.done) controller.close(); else controller.enqueue(item.value);} catch (error) {controller.error(error);}},
          async cancel() {await iterator.return();}
        }).pipeThrough(new CompressionStream("deflate"));
        const reader = compressed.getReader();
        async function* chunks() {try {for (;;) {const item = await reader.read(); if (item.done) return; yield item.value;}} finally {await reader.cancel(); reader.releaseLock();}}
        const pixels = await PdfFileSource.fromStream(backing.fs, backing.directory, chunks(), {signal, chunkBytes: 16384});
        try {
          yield {objectNumber: imageNumber, generationNumber: 0, value: cosDict({Type: cosName("XObject"), Subtype: cosName("Image"),
            Width: cosNumber(raster.width), Height: cosNumber(raster.height), BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB"), Filter: cosName("FlateDecode")}),
          stream: {length: pixels.size, chunks: pixels.stream(0, pixels.size, signal)}};
        } finally {await pixels.close();}
        const original = await PdfFileSource.fromStream(backing.fs, backing.directory, page.streamContents(), {signal, chunkBytes: 16384});
        try {
          async function* text() {
            const [left, bottom, right, top] = attributes.mediaBox;
            yield encode(`q\n${right - left} 0 0 ${top - bottom} ${left} ${bottom} cm\n/PdfaRaster Do\nQ\n`);
            for await (const command of parseContentRangeOperators(original, backing, {signal, chunkBytes: 16384})) yield* invisibleText(command);
          }
          const content = await PdfFileSource.fromStream(backing.fs, backing.directory, text(), {signal, chunkBytes: 16384});
          try {yield {objectNumber: contentNumber, generationNumber: 0, value: cosDict({}), stream: {length: content.size, chunks: content.stream(0, content.size, signal)}};}
          finally {await content.close();}
        } finally {await original.close();}
        dictSet(page.dict, "Contents", cosRef(contentNumber));
        dictSet(page.dict, "Resources", cosDict({Font: dictGet(attributes.resources, "Font"), XObject: cosDict({PdfaRaster: cosRef(imageNumber)})}));
        pdfaDictionary(page.dict, true);
        await replaced.set(BigInt(page.reference!.objectNumber), 1n);
        yield {objectNumber: page.reference!.objectNumber, generationNumber: 0, value: page.dict};
      }
      for await (const object of retainedCosObjects(doc, backing, {signal})) {
        if (await replaced.get(BigInt(object.objectNumber))) continue;
        pdfaDictionary(object.value, part === 1);
        yield object;
      }
    }
    yield* serializeRetainedCosDocumentChunks({objects: objects(), objectOrder: "provided", version: part === 1 ? "1.4" : "1.7", rootRef: doc.crossReference.rootRef,
      infoRef: doc.crossReference.infoRef, idArray: doc.crossReference.idArray, trailer: doc.crossReference.trailer, signal, chunkBytes: 16384}, backing);
  } finally {try {await document?.close();} finally {await source.close();}}
}
