import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfMemoryArena, cosDict, dictGet, type PdfCosDict, type PdfCosNode, type PdfIndexStorage, type PdfRetainedDocument } from "@poe-code/pdf-ast";

/** Borrow already-admitted resource trees only along the active traversal path.
 * Frame memory is charged separately; Form membership stays on caller storage. */
async function* imageParts(document: PdfRetainedDocument, page: PdfCosDict, storage: PdfIndexStorage, signal: AbortSignal): AsyncGenerator<string> {
  const memory = new PdfMemoryArena(storage.memoryBudget);
  type Frame = { objects: PdfCosDict; index: number; bytes: number; parent: Frame | undefined };
  let top: Frame | undefined;
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const visited = new IntegerTable(backing);
  let failed = false, work = 0, hasImages = false;
  async function pageResources() {
    const direct = await document.lookup(dictGet(page, "Resources"));
    if (direct?.value.kind === "dict") return { value: direct.value, inherited: false };
    const parents = new IntegerTable(backing);
    let current: PdfCosDict | undefined = page;
    while (current) {
      signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      const node = dictGet(current, "Resources");
      if (node) {
        const found = await document.lookup(node);
        return found?.value.kind === "dict" && !found.stream ? { value: found.value, inherited: true } : undefined;
      }
      const parent = dictGet(current, "Parent");
      if (parent?.kind === "ref") {
        if (await parents.get(BigInt(parent.objectNumber)) !== undefined) break;
        await parents.set(BigInt(parent.objectNumber), 1n);
      }
      const found = (await document.lookup(parent))?.value;
      current = found?.kind === "dict" ? found : undefined;
    }
    return undefined;
  }
  async function push(node: PdfCosNode | undefined, inherited = false) {
    const resource = await document.lookup(node);
    if (resource?.value.kind !== "dict" || resource.stream) return;
    const found = await document.lookup(dictGet(resource.value, "XObject"));
    if (found?.value.kind !== "dict" || (found.stream && !inherited)) return;
    // PdfPage materializes inherited resource subdictionaries using last-key
    // precedence and JavaScript's property order, including numeric names.
    const bytes = 128 + (inherited ? 256 + found.value.entries.reduce((sum, entry) => sum + 256 + entry.key.decoded.length * 4, 0) : 0);
    memory.retain(bytes);
    const objects = inherited ? cosDict(Object.fromEntries(found.value.entries.map(entry => [entry.key.decoded, entry.value]))) : found.value;
    top = { objects, index: 0, bytes, parent: top };
  }
  try {
    const resources = await pageResources();
    if (resources) await push(resources.value, resources.inherited);
    while (top) {
      signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      const frame = top, entry = frame.objects.entries[frame.index++];
      if (!entry) { top = frame.parent; memory.release(frame.bytes); continue; }
      const reference = entry.value.kind === "ref" ? entry.value : undefined;
      const value = (await document.lookup(entry.value))?.value;
      if (value?.kind !== "dict") continue;
      const subtype = dictGet(value, "Subtype");
      if (subtype?.kind !== "name") continue;
      if (subtype.decoded === "Image") {
        const width = dictGet(value, "Width"), height = dictGet(value, "Height");
        if (!hasImages) { yield "  images:\n"; hasImages = true; }
        yield "    /"; yield entry.key.decoded;
        yield `: ${reference ? `${reference.objectNumber} ${reference.generationNumber} R` : "inline"}, ${width?.kind === "number" ? width.value : 0} x ${height?.kind === "number" ? height.value : 0}\n`;
      } else if (subtype.decoded === "Form") {
        if (reference) {
          if (await visited.get(BigInt(reference.objectNumber)) !== undefined) continue;
          await visited.set(BigInt(reference.objectNumber), 1n);
        }
        await push(dictGet(value, "Resources"));
      }
    }
  } catch (error) { failed = true; throw error; }
  finally {
    top = undefined; memory.close();
    try { await backing.close(); } catch (error) { if (!failed) await Promise.reject(error); }
  }
}

export async function* pageDisplayParts(document: PdfRetainedDocument, storage: PdfIndexStorage, highest: number, withImages: boolean, signal: AbortSignal): AsyncGenerator<string> {
  let count = 0;
  for await (const page of document.pages()) {
    const ref = page.reference ?? { objectNumber: ++highest, generationNumber: 0 };
    yield `page ${++count}: ${ref.objectNumber} ${ref.generationNumber} R\n`;
    if (withImages) yield* imageParts(document, page.dict, storage, signal);
    yield "  content:\n";
    const contents = dictGet(page.dict, "Contents");
    for (const node of contents?.kind === "array" ? contents.items : contents ? [contents] : []) {
      if (node.kind === "ref") yield `    ${node.objectNumber} ${node.generationNumber} R\n`;
    }
  }
  if (!count) yield "\n";
}
