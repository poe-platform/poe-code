import { cosArray, cosDict, cosName, cosNumber, cosString, dictDelete, dictGet, dictSet, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedDocument } from "../retained-document.js";
import { PdfNameIndex } from "../cos/name-index.js";
import { retainedAttachmentNameTokens } from "./retained-attachment-edits.js";
import { stageDeflatedPdf } from "../cos/deflate-staging.js";
import { serializeCosNodeChunks } from "../cos/writer.js";
import { orderRetainedAttachmentNames } from "./retained-attachment-order.js";

export interface RetainedAppendAttachment {
  readonly filename: string;
  readonly chunks: AsyncIterable<Uint8Array>;
  readonly relationship?: string;
}

/** Append compressed attachments, allocating unique document keys while preserving filenames. A page index attaches files only as PushPin page annotations. */
export async function appendRetainedAttachments(document: PdfRetainedDocument, target: PdfMutableObjectStore, storage: PdfIndexStorage,
  attachments: AsyncIterable<RetainedAppendAttachment>, options: { pageIndex?: number; signal?: AbortSignal } = {}): Promise<void> {
  const signal = options.signal ?? new AbortController().signal, appended = new PdfMutableObjectStore(storage, { signal });
  const keys = new PdfNameIndex(storage, Infinity, signal);
  let failed = false, count = 0;
  let order: Awaited<ReturnType<typeof orderRetainedAttachmentNames>> | undefined;
  async function resolve(node: PdfCosNode | undefined) { const found = await document.lookup(node); return found?.stream ? undefined : found; }
  async function save(reference: PdfCosRef, value: PdfCosNode) { await target.set({ objectNumber: reference.objectNumber, generationNumber: reference.generationNumber, value }); }
  try {
    const root = await resolve(document.crossReference.rootRef); if (root?.value.kind !== "dict" || !root.reference) return;
    let owner = root;
    const namesMarker = cosArray([]), associatedMarker = cosArray([]);
    const previousAssociated = options.pageIndex === undefined ? (await resolve(dictGet(root.value, "AF")))?.value : undefined;
    let associated = false;
    if (options.pageIndex === undefined) {
      let names = await resolve(dictGet(root.value, "Names"));
      if (names?.value.kind !== "dict") {
        const value = cosDict({}), reference = await target.allocate(value); names = { value, reference };
        dictSet(root.value, "Names", reference); await save(root.reference, root.value);
      }
      if (names.value.kind !== "dict") throw new Error("Invalid attachment names");
      if (names.reference) owner = names;
      let tree = await resolve(dictGet(names.value, "EmbeddedFiles"));
      if (tree?.value.kind !== "dict") {
        const value = cosDict({ Names: cosArray([]) }), reference = await target.allocate(value); tree = { value, reference };
        dictSet(names.value, "EmbeddedFiles", reference); await save(owner.reference!, owner.value);
      }
      if (tree.value.kind !== "dict") throw new Error("Invalid attachment tree");
      if (tree.reference) owner = tree;
      let key: PdfCosNode | undefined;
      for await (const node of retainedAttachmentNameTokens(document, storage, tree.value, signal)) {
        if (!key) { key = node; continue; }
        const resolved = (await resolve(key))?.value;
        if (resolved?.kind === "string") await keys.intern(resolved.bytes);
        await appended.set({ objectNumber: ++count, generationNumber: 0, value: cosArray([key, node]) });
        key = undefined;
      }
      if (key) await appended.set({ objectNumber: ++count, generationNumber: 0, value: cosArray([key]) });
      dictDelete(tree.value, "Kids"); dictDelete(tree.value, "Limits");
      dictSet(tree.value, "Names", namesMarker);
    }
    let pageOwner: typeof owner | undefined, previousAnnots: PdfCosNode | undefined;
    const annotsMarker = cosArray([]);
    if (options.pageIndex !== undefined) for await (const page of document.pages()) {
      if (page.index !== options.pageIndex) continue;
      if (page.reference) {
        const annots = await resolve(dictGet(page.dict, "Annots"));
        previousAnnots = annots?.value.kind === "array" ? annots.value : undefined;
        if (annots?.value.kind === "array" && annots.reference) pageOwner = { value: annotsMarker, reference: annots.reference };
        else { dictSet(page.dict, "Annots", annotsMarker); pageOwner = { value: page.dict, reference: page.reference }; }
      }
      break;
    }
    for await (const attachment of attachments) {
      signal.throwIfAborted();
      const compressed = await stageDeflatedPdf(attachment.chunks, storage, signal); let itemFailed = false;
      try {
        const embedded = await target.allocate();
        await target.set({ objectNumber: embedded.objectNumber, generationNumber: 0, value: cosDict({ Type: cosName("EmbeddedFile"), Filter: cosName("FlateDecode"), Length: cosNumber(compressed.size) }), stream: { decoded: true, length: compressed.size, chunks: compressed.stream(0, compressed.size, signal) } });
        const associate = options.pageIndex === undefined && attachment.relationship !== undefined;
        const reference = await target.allocate(cosDict({ Type: cosName("Filespec"), F: cosString(attachment.filename), UF: cosString(attachment.filename), EF: cosDict({ F: embedded }), ...(associate ? { AFRelationship: cosName(attachment.relationship!) } : {}) }));
        if (associate) associated = true;
        let annotation: PdfCosRef | undefined;
        if (pageOwner) annotation = await target.allocate(cosDict({ Type: cosName("Annot"), Subtype: cosName("FileAttachment"), Name: cosName("PushPin"), Contents: cosString(attachment.filename), FS: reference, Rect: cosArray([20, 20, 40, 40].map(value => cosNumber(value))) }));
        let key = cosString(attachment.filename);
        if (options.pageIndex === undefined) {
          let suffix = 0;
          while (!(await keys.intern(key.bytes)).added) key = cosString(`${attachment.filename}-${++suffix}`);
        }
        await appended.set({ objectNumber: ++count, generationNumber: 0, value: cosArray([key, reference, ...(annotation ? [annotation] : associate ? [reference] : [])]) });
      } catch (error) { itemFailed = true; throw error; }
      finally { await compressed.close().catch(error => { if (!itemFailed) throw error; }); }
    }
    if (options.pageIndex === undefined) order = await orderRetainedAttachmentNames(appended, storage, signal, async value => {
      const key = value.kind === "array" ? (await resolve(value.items[0]))?.value : undefined;
      return key?.kind === "string" && value.kind === "array" && value.items.length >= 2 ? key : undefined;
    });
    async function* pairs() {
      if (order) for await (const identity of order.values()) yield (await appended.get(identity))!;
      else yield* appended.objects();
    }
    const encoder = new TextEncoder();
    async function* serialized(node: PdfCosNode): AsyncGenerator<Uint8Array> {
      signal.throwIfAborted();
      if (node === namesMarker || node === annotsMarker || node === associatedMarker) {
        yield encoder.encode("[ ");
        const old = node === annotsMarker ? previousAnnots : node === associatedMarker ? previousAssociated : undefined;
        if (old?.kind === "array") for (const item of old.items) { yield* serializeCosNodeChunks(item, { signal }); yield encoder.encode(" "); }
        for await (const pair of pairs()) {
          if (pair.value.kind !== "array") throw new Error("Invalid attachment pair");
          const items = node === namesMarker ? pair.value.items.slice(0, 2) : pair.value.items.slice(2);
          for (const item of items) { yield* serializeCosNodeChunks(item, { signal }); yield encoder.encode(" "); }
        }
        yield encoder.encode("]");
      } else if (node.kind === "dict") {
        yield encoder.encode("<<\n");
        for (const entry of node.entries) { yield* serializeCosNodeChunks(entry.key, { signal }); yield encoder.encode(" "); yield* serialized(entry.value); yield encoder.encode("\n"); }
        yield encoder.encode(">>");
      } else if (node.kind === "array") {
        yield encoder.encode("[ "); for (const item of node.items) { yield* serialized(item); yield encoder.encode(" "); } yield encoder.encode("]");
      } else yield* serializeCosNodeChunks(node, { signal });
    }
    if (associated) dictSet(root.value, "AF", associatedMarker);
    for (const edited of [...(options.pageIndex === undefined ? [owner] : []), ...(associated && owner !== root ? [root] : []), ...(pageOwner && count ? [pageOwner] : [])]) {
      let length = 0; for await (const bytes of serialized(edited.value)) length += bytes.length;
      await target.setSerializedValue({ objectNumber: edited.reference!.objectNumber, generationNumber: edited.reference!.generationNumber, body: { length, chunks: serialized(edited.value) } });
    }
  } catch (error) { failed = true; throw error; }
  finally { const results = await Promise.allSettled([keys.close(), order?.close(), appended.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
}
