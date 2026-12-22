import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { dictDelete, dictGet, dictSet, type PdfCosNode } from "../ast.js";
import { PdfNameIndex } from "../cos/name-index.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfRetainedDocument } from "../retained-document.js";

/** Keep the compatibility name scan, including names inside comments/strings,
 * but stream even a single long token into caller-backed exact membership. */
async function collectNames(input: AsyncIterable<Uint8Array>, names: PdfNameIndex, found: IntegerTable, signal: AbortSignal): Promise<boolean> {
  const iterator = input[Symbol.asyncIterator](), pending: number[] = []; let chunk: Uint8Array = new Uint8Array(), at = 0, ended = false, changed = false, work = 0, failed = false;
  async function peek(index = 0): Promise<number | undefined> {
    while (pending.length <= index && !ended) {
      if (at === chunk.length) { const next = await iterator.next(); if (next.done) { ended = true; break; } chunk = next.value; at = 0; if (!chunk.length) continue; }
      pending.push(chunk[at++]!);
      if (++work % 16384 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); }
    }
    signal.throwIfAborted(); return pending[index];
  }
  async function take() { const value = await peek(); pending.shift(); return value; }
  const delimiter = (byte: number | undefined) => byte === undefined || [32, 9, 10, 13, 47, 60, 62, 91, 93, 40, 41].includes(byte);
  try {
    while (await peek() !== undefined) {
      if (await take() !== 47) continue;
      let length = 0;
      async function* units() {
        while (!delimiter(await peek())) {
          const byte = (await take())!;
          if (byte === 35 && await peek(1) !== undefined) {
            const hex = Number.parseInt(String.fromCharCode((await peek())!, (await peek(1))!), 16);
            if (Number.isFinite(hex)) { await take(); await take(); length++; yield hex & 65535; continue; }
          }
          length++; yield byte;
        }
      }
      const key = BigInt((await names.intern(units())).index);
      if (length && await found.get(key) === undefined) { await found.set(key, 1n); changed = true; }
    }
  } catch (error) { failed = true; throw error; }
  finally { await iterator.return?.().catch(error => { if (!failed) throw error; }); }
  return changed;
}

export async function pruneRetainedResources(document: PdfRetainedDocument, store: PdfMutableObjectStore, storage: PdfIndexStorage, signal: AbortSignal): Promise<void> {
  for await (const page of document.pages()) {
    signal.throwIfAborted();
    async function dictionary(node: PdfCosNode | undefined) {
      const found = await document.lookup(node);
      return !found?.stream && found?.value.kind === "dict" ? found.value : undefined;
    }
    const names = new PdfNameIndex(storage, Infinity, signal), visitedNames = new PdfNameIndex(storage, Infinity, signal);
    const backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal }), found = new IntegerTable(backing);
    let failed = false;
    try {
      const referenced = async (name: string) => await found.get(BigInt((await names.intern(name)).index)) !== undefined;
      await collectNames(page.streamContents(), names, found, signal);
      const annotations = (await document.lookup(dictGet(page.dict, "Annots")))?.value;
      if (annotations?.kind === "array") for (const item of annotations.items) {
        const annotation = await dictionary(item), appearance = await dictionary(annotation && dictGet(annotation, "AP"));
        const normal = appearance && await document.lookup(dictGet(appearance, "N"));
        if (normal?.stream && normal.reference) await collectNames(document.objects.decodeStream(normal.reference.objectNumber, normal.reference.generationNumber), names, found, signal);
      }
      const original = await dictionary(dictGet(page.dict, "Resources")) ?? (await page.attributes()).resources;
      // Resource owners and categories may be shared by pages or Forms. Keep
      // pruning local to this page without changing their original objects.
      const resources = { ...original, entries: original.entries.slice() };
      dictSet(page.dict, "Resources", resources);
      let changed = true;
      while (changed) {
        changed = false;
        for (const category of ["XObject", "Pattern", "Font"]) {
          const sub = await dictionary(dictGet(resources, category)); if (!sub) continue;
          for (const entry of sub.entries) {
            signal.throwIfAborted();
            if (!await referenced(entry.key.decoded) || !(await visitedNames.intern(`${category}:${entry.key.decoded}`)).added) continue;
            const object = await document.lookup(entry.value);
            if (object?.value.kind !== "dict") continue;
            // Local resource dictionaries remain reachable through their owner.
            // Only streams using this page's scope can keep page aliases alive.
            if (await dictionary(dictGet(object.value, "Resources"))) continue;
            if (category === "Font") {
              const programs = await dictionary(dictGet(object.value, "CharProcs"));
              for (const program of programs?.entries ?? []) {
                signal.throwIfAborted();
                const glyph = await document.lookup(program.value);
                if (glyph?.stream && glyph.reference && await collectNames(document.objects.decodeStream(glyph.reference.objectNumber, glyph.reference.generationNumber), names, found, signal)) changed = true;
              }
            } else if (object.stream && object.reference && await collectNames(document.objects.decodeStream(object.reference.objectNumber, object.reference.generationNumber), names, found, signal)) changed = true;
          }
        }
      }
      for (const category of ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"]) {
        const sub = await dictionary(dictGet(resources, category)); if (!sub) continue;
        const entries = [];
        for (const entry of sub.entries) if (await referenced(entry.key.decoded)) entries.push(entry);
        if (entries.length) dictSet(resources, category, { kind: "dict", entries });
        else dictDelete(resources, category);
      }
      if (page.reference) await store.set({ objectNumber: page.reference.objectNumber, generationNumber: page.reference.generationNumber, value: page.dict });
    } catch (error) { failed = true; throw error; }
    finally { const results = await Promise.allSettled([names.close(), visitedNames.close(), backing.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
  }
}
