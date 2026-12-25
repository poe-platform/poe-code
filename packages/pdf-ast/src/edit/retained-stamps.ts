import { preserveRetainedStamp } from "./retained-preserve-stamp.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import type { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedDocument, PdfRetainedPage } from "../retained-document.js";
import { PdfError } from "../errors.js";
import { PdfFileSource } from "../source.js";
import { RetainedContentEditor } from "./retained-content-edit.js";
import { editRetainedDocument } from "./retained-graph.js";
import { replaceRetainedPdfName } from "./retained-name-replacement.js";

export interface RetainedStampInput {
  readonly source: PdfRetainedDocument;
  readonly mode: "overlay" | "underlay";
  /** Preserve encoded content streams and apply collision renames simultaneously. */
  readonly preserveStreams?: boolean;
  /** Zero-based page pairs, consumed in order; duplicates are applied repeatedly. */
  readonly pages: Iterable<{ sourceIndex: number; targetIndex: number }> | AsyncIterable<{ sourceIndex: number; targetIndex: number }>;
}

/** Stamp one page at a time; content, clone identities and page indexes use caller backing. */
export async function stampRetainedPages(document: PdfRetainedDocument, store: PdfMutableObjectStore, storage: PdfIndexStorage,
  getPage: (index: number) => Promise<PdfRetainedPage>, stamps: Iterable<RetainedStampInput> | AsyncIterable<RetainedStampInput>, signal: AbortSignal): Promise<void> {
  const editor = await RetainedContentEditor.open(store, storage, signal); let counter = 1, failed = false, work = 0;
  const targetBacking = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const targets = new IntegerTable(targetBacking);
  async function checkpoint() { signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); }
  try {
    for await (const stamp of stamps) {
      const source = await editRetainedDocument(stamp.source, storage, { signal });
      const backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal }), memo = new IntegerTable(backing);
      let stampFailed = false;
      async function clone(node: PdfCosNode, depth = 0): Promise<PdfCosNode> {
        await checkpoint();
        if (depth > source.document.depthLimit) throw new PdfError("E_LIMIT", "PDF stamp clone depth limit exceeded");
        if (node.kind === "ref") {
          const found = await memo.get(BigInt(node.objectNumber)); if (found !== undefined) return cosRef(Number(found));
          // The compatibility clone resolves identities by object number.
          const identity = await source.document.crossReference.index.get(node.objectNumber, signal);
          const object = identity ? await source.document.objects.get(node.objectNumber, identity.generationNumber ?? 0) : undefined;
          if (!object) { if (!stamp.preserveStreams) return { kind: "null" }; const reference = await store.allocate(cosDict({})); await memo.set(BigInt(node.objectNumber), BigInt(reference.objectNumber)); return reference; }
          const reference = await store.allocate({ kind: "null" }); await memo.set(BigInt(node.objectNumber), BigInt(reference.objectNumber));
          const value = await clone(object.value, depth + 1);
          await editor.set(reference, value, object.stream ? { decoded: object.decoded ?? false, length: object.stream.end - object.stream.start,
            chunks: source.document.objects.decodeStream(node.objectNumber, object.generationNumber, { raw: true }) } : undefined);
          return reference;
        }
        if (node.kind === "array") { const items = []; for (const item of node.items) items.push(await clone(item, depth + 1)); return cosArray(items); }
        if (node.kind === "dict") {
          const entries = []; for (const entry of node.entries) if (entry.key.decoded !== "Parent") entries.push({ key: { ...entry.key }, value: await clone(entry.value, depth + 1) });
          if (stamp.preserveStreams) { const dict = cosDict({}); for (const entry of entries) dictSet(dict, entry.key.decoded, entry.value); return dict; }
          return { kind: "dict", entries };
        }
        return node;
      }
      try {
        // Underlays are prepended, so consume the selected pairs backwards to
        // preserve their paint order. Keep unbounded selections on caller backing.
        async function* pairs() {
          if (stamp.mode !== "underlay") { yield* stamp.pages; return; }
          const targets = new IntegerTable(backing), sources = new IntegerTable(backing);
          let count = 0n;
          for await (const pair of stamp.pages) {
            await checkpoint();
            await targets.set(count, BigInt(pair.targetIndex));
            await sources.set(count++, BigInt(pair.sourceIndex));
          }
          while (count > 0n) {
            --count;
            yield { targetIndex: Number(await targets.get(count)), sourceIndex: Number(await sources.get(count)) };
          }
        }
        for await (const pair of pairs()) {
          await checkpoint();
          const page = await getPage(pair.targetIndex), other = await source.getPage(pair.sourceIndex);
          if (stamp.preserveStreams) { await preserveRetainedStamp(document, source.document, page, other, store, editor, storage, clone, stamp.mode, signal); continue; }
          const target = await PdfFileSource.fromStream(storage.fs, storage.directory, page.streamContents(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal });
          let content: PdfFileSource | undefined, pageFailed = false;
          try {
            content = await PdfFileSource.fromStream(storage.fs, storage.directory, other.streamContents(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal });
            let dstAttributes = await page.attributes();
            const srcAttributes = await other.attributes();
            let targetCall: string | undefined;
            if (await targets.get(BigInt(pair.targetIndex)) === undefined) {
              // QPDF gives the original painting its own clipping and resource
              // scope. Convert it once, before composing any stamps on this page.
              const formDict = cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
                BBox: cosArray(dstAttributes.trimBox.map(value => cosNumber(value))), Resources: dstAttributes.resources });
              const targetGroup = dictGet(page.dict, "Group");
              if (targetGroup) dictSet(formDict, "Group", targetGroup);
              const form = await store.allocate();
              await editor.set(form, formDict, { decoded: true, length: target.size, chunks: target.stream(0, target.size, signal) });
              const resources = cosDict({ XObject: cosDict({ QTgt: form }) });
              dictSet(page.dict, "Resources", resources);
              const [mx0, my0, mx1, my1] = dstAttributes.mediaBox, [x0, y0, x1, y1] = dstAttributes.trimBox;
              targetCall = `1 0 0 1 ${(mx0 + mx1 - x0 - x1) / 2} ${(my0 + my1 - y0 - y1) / 2} cm\n/QTgt Do`;
              dstAttributes = { ...dstAttributes, resources };
              await targets.set(BigInt(pair.targetIndex), 1n);
            }
            const group = dictGet(other.dict, "Group");
            if (group && (await source.document.lookup(group))?.value.kind === "dict") {
              // A graphics-state save is not a transparency boundary. Keep the
              // source group and resource namespace together inside a Form.
              const formDict = cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
                BBox: cosArray(srcAttributes.trimBox.map(value => cosNumber(value))),
                Resources: await clone(srcAttributes.resources), Group: await clone(group)
              });
              const form = await store.allocate();
              await editor.set(form, formDict, { decoded: true, length: content.size, chunks: content.stream(0, content.size, signal) });
              // Detach only the dictionaries we change; other pages may share them.
              const resources = cosDict(Object.fromEntries(dstAttributes.resources.entries.map(entry => [entry.key.decoded, entry.value])));
              const existing = await document.lookup(dictGet(resources, "XObject"));
              const forms = cosDict(existing?.value.kind === "dict" ? Object.fromEntries(existing.value.entries.map(entry => [entry.key.decoded, entry.value])) : {});
              let name: string;
              do { name = `QStp${counter++}`; await checkpoint(); } while (dictGet(forms, name));
              dictSet(forms, name, form); dictSet(resources, "XObject", forms); dictSet(page.dict, "Resources", resources);
              const encoder = new TextEncoder(), open = retainedStampTransform(
                { ...dstAttributes, mediaBox: dstAttributes.trimBox }, { ...srcAttributes, mediaBox: srcAttributes.trimBox });
              async function* contents() {
                for (const isStamp of stamp.mode === "underlay" ? [true, false] : [false, true]) {
                  if (isStamp) yield encoder.encode(`${open}/${name} Do\nQ\n`);
                  else { yield encoder.encode("q\n"); if (targetCall !== undefined) yield encoder.encode(targetCall); else yield* target.stream(0, target.size, signal); yield encoder.encode("\nQ\n"); }
                }
              }
              await editor.replace(page, contents());
              continue;
            }
            // Only the seven resource-category owners and the page/resource owners
            // are cached. Keep aliases canonical without a document-sized map.
            const owners = new Map<string, { reference: PdfCosRef; value: PdfCosDict }>();
            const key = (ref: PdfCosRef) => `${ref.objectNumber}:${ref.generationNumber}`;
            if (page.reference) owners.set(key(page.reference), { reference: page.reference, value: page.dict });
            async function dictionary(node: PdfCosNode | undefined) {
              const cached = node?.kind === "ref" ? owners.get(key(node)) : undefined; if (cached) return cached;
              const found = await document.lookup(node); if (found?.stream || found?.value.kind !== "dict") return;
              const result = { ...found, value: found.value }; if (result.reference) owners.set(key(result.reference), { reference: result.reference, value: result.value });
              return result;
            }
            let resources = await dictionary(dictGet(page.dict, "Resources"));
            if (!resources) {
              const entries = [];
              for (const entry of dstAttributes.resources.entries) {
                const sub = await document.lookup(entry.value);
                entries.push({ key: { ...entry.key }, value: sub?.value.kind === "dict" && !sub.stream ? cosDict(Object.fromEntries(sub.value.entries.map(item => [item.key.decoded, item.value]))) : entry.value });
              }
              resources = { value: { kind: "dict", entries } }; dictSet(page.dict, "Resources", resources.value);
            }
            for (const category of ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"]) {
              const src = await source.document.lookup(dictGet(srcAttributes.resources, category)); if (src?.stream || src?.value.kind !== "dict") continue;
              let dst = await dictionary(dictGet(resources.value, category));
              if (!dst) { dst = { value: cosDict({}) }; dictSet(resources.value, category, dst.value); }
              for (const entry of src.value.entries) {
                let name = entry.key.decoded;
                if (dictGet(dst.value, name)) {
                  name = `QStp${counter++}_${name}`;
                  const replacement = await PdfFileSource.fromStream(storage.fs, storage.directory,
                    replaceRetainedPdfName(content.stream(0, content.size, signal), entry.key.decoded, name, storage, { signal }), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal });
                  const previous = content; content = replacement; await previous.close();
                }
                dictSet(dst.value, name, await clone(entry.value));
              }
            }
            for (const owner of owners.values()) await editor.set(owner.reference, owner.value);
            const stampOpenStr = retainedStampTransform({ ...dstAttributes, mediaBox: dstAttributes.trimBox }, { ...srcAttributes, mediaBox: srcAttributes.trimBox });
            const encoder = new TextEncoder(), stamped = content;
            async function* contents() {
              for (const isStamp of stamp.mode === "underlay" ? [true, false] : [false, true]) {
                yield encoder.encode(isStamp ? stampOpenStr : "q\n");
                const input = isStamp ? stamped : target;
                if (!isStamp && targetCall !== undefined) yield encoder.encode(targetCall);
                else yield* input.stream(0, input.size, signal);
                yield encoder.encode("\nQ\n");
              }
            }
            await editor.replace(page, contents());
          } catch (error) { pageFailed = true; throw error; }
          finally { const results = await Promise.allSettled([target.close(), content?.close()]); if (!pageFailed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
        }
      } catch (error) { stampFailed = true; throw error; }
      finally { const results = await Promise.allSettled([source.close(), backing.close()]); if (!stampFailed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
    }
  } catch (error) { failed = true; throw error; }
  finally { const results = await Promise.allSettled([editor.close(), targetBacking.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
}

export function retainedStampTransform(dstAttributes: { mediaBox: readonly [number, number, number, number]; rotation: number; userUnit?: number | undefined }, srcAttributes: { mediaBox: readonly [number, number, number, number]; rotation: number; userUnit?: number | undefined }): string {
  const [dx0, dy0, dx1, dy1] = dstAttributes.mediaBox;
  const [sx0, sy0, sx1, sy1] = srcAttributes.mediaBox;
  const width = Math.abs(sx1 - sx0), height = Math.abs(sy1 - sy0);
  const clip = `${sx0} ${sy0} ${sx1 - sx0} ${sy1 - sy0} re W n\n`;
  if (width === 0 || height === 0) return `q\n${clip}`;
  const rotation = ((dstAttributes.rotation - srcAttributes.rotation) % 360 + 360) % 360;
  const swapped = rotation === 90 || rotation === 270;
  const dstUnit = dstAttributes.userUnit ?? 1, srcUnit = srcAttributes.userUnit ?? 1;
  const unitScale = (Number.isFinite(srcUnit) && srcUnit > 0 ? srcUnit : 1) / (Number.isFinite(dstUnit) && dstUnit > 0 ? dstUnit : 1);
  // qpdf preserves physical stamp size, shrinking only when it exceeds the target.
  const scale = Math.min(unitScale, Math.abs(dx1 - dx0) / (swapped ? height : width), Math.abs(dy1 - dy0) / (swapped ? width : height));
  const a = rotation === 180 ? -scale : swapped ? 0 : scale;
  const b = rotation === 90 ? scale : rotation === 270 ? -scale : 0;
  const c = -b, d = a;
  const sx = (sx0 + sx1) / 2, sy = (sy0 + sy1) / 2;
  const tx = (dx0 + dx1) / 2 - a * sx - c * sy;
  const ty = (dy0 + dy1) / 2 - b * sx - d * sy;
  return `q\n${[a, b, c, d, tx, ty].map(n => Number(n.toFixed(6))).join(" ")} cm\n${clip}`;
}
