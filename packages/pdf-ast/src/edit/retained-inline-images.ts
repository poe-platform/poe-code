import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosDict, cosName, dictDelete, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import type { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { parseContentStreamEvents } from "../content/range-events.js";
import { serializeContentEventChunks } from "../content/serializer.js";
import type { PdfContentEvent } from "../content/parser.js";
import { PdfFileSource } from "../source.js";
import type { PdfRetainedDocument, PdfRetainedPage } from "../retained-document.js";
import { PdfNameIndex } from "../cos/name-index.js";
import { stageDeflatedPdf } from "../cos/deflate-staging.js";
import { RetainedContentEditor } from "./retained-content-edit.js";

export interface RetainedInlineImageOptions { readonly minBytes?: number; readonly compress?: boolean }

export async function externalizeRetainedInlineImages(document: PdfRetainedDocument, store: PdfMutableObjectStore, storage: PdfIndexStorage, options: RetainedInlineImageOptions, signal: AbortSignal): Promise<void> {
  const minimum = options.minBytes ?? 1024;
  if (!Number.isSafeInteger(minimum) || minimum < 0) throw new RangeError("Invalid inline-image minimum size");
  const editor = await RetainedContentEditor.open(store, storage, signal);
  const paths = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const keys: Record<string, string> = { BPC: "BitsPerComponent", CS: "ColorSpace", D: "Decode", DP: "DecodeParms", F: "Filter", H: "Height", IM: "ImageMask", I: "Interpolate", W: "Width" };
  const colors: Record<string, string> = { G: "DeviceGray", RGB: "DeviceRGB", CMYK: "DeviceCMYK", I: "Indexed" };
  const filters: Record<string, string> = { AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode", Fl: "FlateDecode", RL: "RunLengthDecode", CCF: "CCITTFaxDecode", DCT: "DCTDecode" };
  const visited = new PdfNameIndex(storage, Infinity, signal);
  let counter = 1, failed = false;
  try {
    async function transform(dict: PdfCosDict, reference: PdfCosRef | undefined, input: AsyncIterable<Uint8Array>, inherited: PdfCosDict, page?: PdfRetainedPage): Promise<void> {
      signal.throwIfAborted(); let modified = false;
      type Dictionary = { value: PdfCosDict; reference?: PdfCosRef };
      let resources: Dictionary | undefined, xobjects: Dictionary | undefined;
      async function dictionary(node: PdfCosNode | undefined): Promise<Dictionary | undefined> {
        const found = await document.lookup(node); if (found?.stream || found?.value.kind !== "dict") return;
        const same = (reference?: PdfCosRef) => found.reference && reference && found.reference.objectNumber === reference.objectNumber && found.reference.generationNumber === reference.generationNumber;
        return { ...found, value: same(reference) ? dict : same(resources?.reference) ? resources!.value : found.value };
      }
      resources = await dictionary(dictGet(dict, "Resources"));
      if (!resources) {
        const entries = [];
        for (const entry of inherited.entries) {
          const sub = await dictionary(entry.value);
          entries.push({ key: { ...entry.key }, value: sub ? cosDict(Object.fromEntries(sub.value.entries.map(item => [item.key.decoded, item.value]))) : entry.value });
        }
        resources = { value: { kind: "dict", entries } }; dictSet(dict, "Resources", resources.value);
      }
      const pageResources: PdfCosDict = { ...resources.value, entries: resources.value.entries.slice() };
      xobjects = await dictionary(dictGet(resources.value, "XObject"));
      if (xobjects) xobjects = { value: { ...xobjects.value, entries: xobjects.value.entries.slice() } };
      async function* transformed(): AsyncGenerator<PdfContentEvent> {
        const events = parseContentStreamEvents(input, storage, { pathStorage: paths, maxDepth: Infinity, maxNodes: Infinity, maxTokenBytes: Infinity, signal });
        for await (const event of events) {
          if (event.kind === "xobject") {
            const form = await document.lookup(xobjects && dictGet(xobjects.value, event.name));
            if (form?.stream && form.reference && form.value.kind === "dict") {
              const subtype = dictGet(form.value, "Subtype");
              if (subtype?.kind === "name" && subtype.decoded === "Form" && (await visited.intern(`${form.reference.objectNumber}:${form.reference.generationNumber}`)).added) {
                await transform(form.value, form.reference, document.objects.decodeStream(form.reference.objectNumber, form.reference.generationNumber), resources!.value);
              }
            }
          }
          const length = event.kind === "inline-image" ? event.data instanceof Uint8Array ? event.data.length : event.data.end - event.data.start : 0;
          if (event.kind !== "inline-image" || length < minimum) { yield event; continue; }
          if (!xobjects) xobjects = { value: cosDict() };
          let name = `ImExt${counter++}`;
          while (dictGet(xobjects.value, name)) { signal.throwIfAborted(); name = `ImExt${counter++}`; }
          const value = cosDict({ Type: cosName("XObject"), Subtype: cosName("Image") });
          for (const entry of event.dict.entries) {
            const key = keys[entry.key.decoded] ?? entry.key.decoded;
            let item = entry.value;
            if (key === "ColorSpace" && item.kind === "name") {
              if (colors[item.decoded]) item = cosName(colors[item.decoded]!);
              else if (!["DeviceGray", "DeviceRGB", "DeviceCMYK", "Pattern"].includes(item.decoded)) {
                const colorSpaces = await dictionary(dictGet(resources!.value, "ColorSpace"));
                if (colorSpaces) item = dictGet(colorSpaces.value, item.decoded) ?? item;
              }
            } else if (key === "Filter" && item.kind === "name") item = cosName(filters[item.decoded] ?? item.decoded);
            dictSet(value, key, item);
          }
          const reference = await store.allocate(), data = event.data;
          async function* chunks() { if (data instanceof Uint8Array) yield data; else yield* data.source.stream(data.start, data.end - data.start, signal); }
          await editor.set(reference, value, { decoded: dictGet(value, "Filter") === undefined && dictGet(value, "F") === undefined, length, chunks: chunks() });
          dictSet(xobjects.value, name, reference); modified = true;
          yield { kind: "xobject", name };
        }
      }
      const content = await PdfFileSource.fromStream(storage.fs, storage.directory, serializeContentEventChunks(transformed(), storage, { signal }), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal });
      let contentFailed = false;
      try {
        if (modified) {
          // Keep new image names local when pages share resource dictionaries.
          dictSet(pageResources, "XObject", xobjects!.value);
          dictSet(dict, "Resources", pageResources);
        }
        if (page) {
          if (reference) await editor.set(reference, dict);
          if (modified) await editor.replace(page, content.stream(0, content.size, signal), options.compress ?? true);
        } else if (modified && reference) {
          dictDelete(dict, "Filter"); dictDelete(dict, "DecodeParms");
          const compressed = options.compress ?? true;
          const source = compressed ? await stageDeflatedPdf(content.stream(0, content.size, signal), storage, signal) : content;
          let streamFailed = false;
          try {
            if (compressed) dictSet(dict, "Filter", cosName("FlateDecode"));
            await editor.set(reference, dict, { decoded: true, length: source.size, chunks: source.stream(0, source.size, signal) });
          } catch (error) { streamFailed = true; throw error; }
          finally { if (source !== content) await source.close().catch(error => { if (!streamFailed) throw error; }); }
        }
      } catch (error) { contentFailed = true; throw error; }
      finally { await content.close().catch(error => { if (!contentFailed) throw error; }); }
    }
    for await (const page of document.pages()) {
      await transform(page.dict, page.reference, page.streamContents(), (await page.attributes()).resources, page);
    }
  } catch (error) { failed = true; throw error; }
  finally { const results = await Promise.allSettled([editor.close(), paths.close(), visited.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
}
