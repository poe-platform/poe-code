import { PdfMemoryArena } from "../memory-budget.js";
import { stageDeflatedPdf } from "../cos/deflate-staging.js";
import { RetainedContentEditor } from "./retained-content-edit.js";
import { cosArray, cosDict, cosName, cosNumber, dictGet, dictSet, type PdfCosNode } from "../ast.js";
import type { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedDocument } from "../retained-document.js";

/** Flatten page rotations while keeping decoded contents and reference counts on caller storage. */
export async function flattenRetainedRotations(document: PdfRetainedDocument, store: PdfMutableObjectStore, storage: PdfIndexStorage, signal: AbortSignal): Promise<void> {
  const editor = await RetainedContentEditor.open(store, storage, signal);
  const geometryMemory = new PdfMemoryArena(storage.memoryBudget);
  let failed = false, work = 0;
  async function checkpoint() { signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); }
  try {
    for await (const page of document.pages()) {
      await checkpoint(); const attributes = await page.attributes(), rotation = attributes.rotation;
      if (!rotation || !page.reference) continue;
      const [x0, y0, x1, y1] = attributes.mediaBox, xSum = x0 + x1, ySum = y0 + y1;
      function point(x: number, y: number): [number, number] { return rotation === 90 ? [y, xSum - x] : rotation === 180 ? [xSum - x, ySum - y] : [ySum - y, x]; }
      async function rectangle(node: PdfCosNode | undefined, noRotate = false) {
        const array = (await document.lookup(node))?.value; if (array?.kind !== "array" || array.items.length < 4) return;
        const numbers = [];
        for (const item of array.items.slice(0, 4)) { const value = (await document.lookup(item))?.value; numbers.push(value?.kind === "number" ? value.value : 0); }
        if (noRotate) {
          // NoRotate fixes the upper-left anchor while keeping the appearance upright.
          const [x, y] = point(Math.min(numbers[0]!, numbers[2]!), Math.max(numbers[1]!, numbers[3]!));
          return cosArray([x, y - Math.abs(numbers[3]! - numbers[1]!), x + Math.abs(numbers[2]! - numbers[0]!), y].map(value => cosNumber(value)));
        }
        const a = point(numbers[0]!, numbers[1]!), b = point(numbers[2]!, numbers[3]!);
        return cosArray([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])].map(value => cosNumber(value)));
      }
      async function appearance(node: PdfCosNode, depth = 0): Promise<PdfCosNode> {
        await checkpoint();
        const found = await document.lookup(node);
        if (found?.value.kind !== "dict") return node;
        // Copy the AP/state dictionaries and streams: another widget may use
        // the same appearance under a different page rotation.
        const copy = cosDict(Object.fromEntries(found.value.entries.map(entry => [entry.key.decoded, entry.value])));
        if (found.stream && found.reference) {
          const matrix = (await document.lookup(dictGet(copy, "Matrix")))?.value;
          const values = [1, 0, 0, 1, 0, 0];
          if (matrix?.kind === "array" && matrix.items.length >= 6) {
            for (let i = 0; i < 6; i++) {
              const value = (await document.lookup(matrix.items[i]))?.value;
              if (value?.kind === "number") values[i] = value.value;
            }
          }
          const [a, b, c, d, e, f] = values as [number, number, number, number, number, number];
          const transformed = rotation === 90 ? [b, -a, d, -c, f, xSum - e]
            : rotation === 180 ? [-a, -b, -c, -d, xSum - e, ySum - f] : [-b, a, -d, c, ySum - f, e];
          dictSet(copy, "Matrix", cosArray(transformed.map(value => cosNumber(value))));
          const source = await store.get(found.reference.objectNumber), reference = await store.allocate();
          const stream = source!.stream!;
          await editor.set(reference, copy, { ...stream, chunks: (async function* () { yield* stream.chunks; })() });
          return reference;
        }
        if (depth >= 2) return node;
        for (const entry of copy.entries) {
          if (depth || ["N", "R", "D"].includes(entry.key.decoded)) dictSet(copy, entry.key.decoded, await appearance(entry.value, depth + 1));
        }
        return copy;
      }
      const prefix = rotation === 90 ? `q\n0 -1 1 0 0 ${xSum} cm\n` : rotation === 180 ? `q\n-1 0 0 -1 ${xSum} ${ySum} cm\n` : `q\n0 1 -1 0 ${ySum} 0 cm\n`;
      if (rotation !== 180) dictSet(page.dict, "MediaBox", cosArray([y0, x0, y1, x1].map(value => cosNumber(value))));
      // CropBox is inherited; copy its effective value without editing the shared ancestor.
      for (const key of ["CropBox", "BleedBox", "TrimBox", "ArtBox"]) { const mapped = await rectangle(key === "CropBox" ? cosArray(attributes.cropBox.map(value => cosNumber(value))) : dictGet(page.dict, key)); if (mapped) dictSet(page.dict, key, mapped); }
      const annotations = await document.lookup(dictGet(page.dict, "Annots"));
      if (annotations?.value.kind === "array") {
        for (const item of annotations.value.items) {
          const annotation = item.kind === "ref" && item.objectNumber === page.reference.objectNumber && item.generationNumber === page.reference.generationNumber ? { value: page.dict, reference: page.reference } : await document.lookup(item); if (annotation?.value.kind !== "dict" || annotation.stream) continue;
          const flags = (await document.lookup(dictGet(annotation.value, "F")))?.value;
          const noRotate = flags?.kind === "number" && (flags.value & 16) !== 0;
          const mapped = await rectangle(dictGet(annotation.value, "Rect"), noRotate); if (!mapped) continue;
          let transform = point;
          if (noRotate) {
            const rect = (await document.lookup(dictGet(annotation.value, "Rect")))!.value;
            if (rect.kind !== "array") continue;
            const values = [];
            for (const item of rect.items.slice(0, 4)) { const value = (await document.lookup(item))?.value; values.push(value?.kind === "number" ? value.value : 0); }
            const x = Math.min(values[0]!, values[2]!), y = Math.max(values[1]!, values[3]!);
            const [movedX, movedY] = point(x, y);
            transform = (px, py) => [px + movedX - x, py + movedY - y];
          }
          async function coordinates(node: PdfCosNode, group = 2): Promise<PdfCosNode> {
            const array = (await document.lookup(node))?.value;
            if (array?.kind !== "array" || array.items.length % group) return node;
            geometryMemory.retain(64 + array.items.length * 192);
            const items: PdfCosNode[] = [];
            for (let i = 0; i < array.items.length; i += 2) {
              await checkpoint();
              const x = (await document.lookup(array.items[i]))?.value, y = (await document.lookup(array.items[i + 1]))?.value;
              if (x?.kind !== "number" || y?.kind !== "number") return node;
              const [px, py] = transform(x.value, y.value);
              items.push(cosNumber(px), cosNumber(py));
            }
            return cosArray(items);
          }
          for (const key of ["QuadPoints", "L", "Vertices"]) {
            const node = dictGet(annotation.value, key);
            if (node) dictSet(annotation.value, key, await coordinates(node, key === "QuadPoints" ? 8 : key === "L" ? 4 : 2));
          }
          const ink = (await document.lookup(dictGet(annotation.value, "InkList")))?.value;
          if (ink?.kind === "array") {
            geometryMemory.retain(64 + ink.items.length * 16);
            const strokes = [];
            for (const stroke of ink.items) { await checkpoint(); strokes.push(await coordinates(stroke)); }
            dictSet(annotation.value, "InkList", cosArray(strokes));
          }
          dictSet(annotation.value, "Rect", mapped);
          const ap = dictGet(annotation.value, "AP");
          if (ap && !noRotate) dictSet(annotation.value, "AP", await appearance(ap));
          if (annotation.reference) await editor.set(annotation.reference, annotation.value);
        }
        if (annotations.reference) await editor.set(annotations.reference, annotations.value);
      }
      // Persist geometry before checking content sharing, as the buffered editor does.
      await editor.set(page.reference, page.dict);
      const encoder = new TextEncoder();
      const patterns = await document.lookup(dictGet(attributes.resources, "Pattern"));
      let invocation: Uint8Array | undefined;
      if (patterns?.value.kind === "dict" && patterns.value.entries.length) {
        // A cm alone leaves patterns in the old default user space. One Form
        // moves that default space while preserving shared/nested patterns.
        const resources = cosDict(Object.fromEntries(attributes.resources.entries.map(entry => [entry.key.decoded, entry.value])));
        const existing = (await document.lookup(dictGet(resources, "XObject")))?.value;
        const forms = cosDict(existing?.kind === "dict" ? Object.fromEntries(existing.entries.map(entry => [entry.key.decoded, entry.value])) : {});
        geometryMemory.retain(256 + (resources.entries.length + forms.entries.length) * 192);
        let name = "QRot", suffix = 0;
        while (dictGet(forms, name)) { await checkpoint(); name = `QRot${++suffix}`; }
        const source = await stageDeflatedPdf(page.streamContents(), storage, signal);
        try {
          const reference = await store.allocate();
          await editor.set(reference, cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray(attributes.mediaBox.map(value => cosNumber(value))), Resources: attributes.resources, Filter: cosName("FlateDecode")
          }), { decoded: true, length: source.size, chunks: source.stream(0, source.size, signal) });
          dictSet(forms, name, reference);
        } finally { await source.close(); }
        dictSet(resources, "XObject", forms);
        dictSet(page.dict, "Resources", resources);
        invocation = encoder.encode(`/${name} Do\n`);
      }
      async function* contents() { yield encoder.encode(prefix); if (invocation) yield invocation; else yield* page.streamContents(); yield encoder.encode("\nQ\n"); }
      dictSet(page.dict, "Rotate", cosNumber(0));
      await editor.replace(page, contents());
      geometryMemory.close();
    }
  } catch (error) { failed = true; throw error; }
  finally { geometryMemory.close(); await editor.close().catch(error => { if (!failed) throw error; }); }
}
