import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource, PdfMutableObjectStore, PdfNameIndex, cosDict, cosNumber, cosString, decodePdfString, dictGet, type PdfCosNode, type PdfRetainedDocument } from "@poe-code/pdf-ast";

type Storage = ConstructorParameters<typeof PdfMutableObjectStore>[0];

/** Decode all attachments into one sequential spool before publication. The
 * mutable index holds only names and ranges, never a second copy of payloads. */
export async function* retainedUnpack(document: PdfRetainedDocument, storage: Storage, directory: string, inputNames: Iterable<string>, signal: AbortSignal, includeSentinel = false, includePages = true): AsyncGenerator<{ path: string; chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> }> {
  const names = new PdfNameIndex(storage, Infinity, signal), outputs = new PdfMutableObjectStore(storage, { signal });
  const stack = new PdfMutableObjectStore(storage, { signal }), backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal }), seen = new IntegerTable(backing);
  const cleanDir = directory.endsWith("/") ? directory.slice(0, -1) : directory;
  let pending = 0, work = 0, total = 0, failed = false;
  let payloads: PdfFileSource | undefined;
  async function checkpoint() { signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); }
  async function resolve(node: PdfCosNode | undefined) { await checkpoint(); const found = await document.lookup(node); return found?.stream ? undefined : found?.value; }
  async function* spec(raw: PdfCosNode | undefined, fallback = "attachment.bin"): AsyncGenerator<Uint8Array> {
    const dict = await resolve(raw); if (dict?.kind !== "dict") return;
    const filename = await resolve(dictGet(dict, "UF") ?? dictGet(dict, "F"));
    const name = filename?.kind === "string" ? decodePdfString(filename) : fallback;
    const leaf = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
    if (!leaf || leaf === "." || leaf === ".." || leaf.includes("\0")) throw new Error("Invalid embedded attachment filename");
    const ef = await resolve(dictGet(dict, "EF")); if (ef?.kind !== "dict") return;
    const data = await document.lookup(dictGet(ef, "UF") ?? dictGet(ef, "F") ?? dictGet(ef, "DOS") ?? dictGet(ef, "Mac") ?? dictGet(ef, "Unix"));
    if (!data?.stream || !data.reference) return;
    const path = cleanDir && cleanDir !== "." ? `${cleanDir}/${leaf}` : leaf;
    const nameIndex = await names.intern(path);
    const offset = total;
    for await (const bytes of document.objects.decodeStream(data.reference.objectNumber, data.reference.generationNumber)) {
      // The spool admits each chunk's size before advancing this generator.
      yield bytes;
      total += bytes.length;
    }
    await outputs.set({ objectNumber: nameIndex.index + 1, generationNumber: 0,
      value: cosDict({ Path: cosString(path), Offset: cosNumber(offset), Length: cosNumber(total - offset) }) });
  }
  const push = async (value: PdfCosNode) => { await checkpoint(); await stack.set({ objectNumber: ++pending, generationNumber: 0, value }); };
  async function* associated(raw: PdfCosNode | undefined) { const array = await resolve(raw); if (array?.kind === "array") for (const item of array.items) yield* spec(item); }
  async function* decode() {
    // A legacy Map keeps overwritten input keys ahead of newly extracted files.
    for (const name of inputNames) await names.intern(name);
    const root = await resolve(document.crossReference.rootRef);
    if (root?.kind === "dict") {
      const dictionary = await resolve(dictGet(root, "Names")), tree = dictionary?.kind === "dict" ? dictGet(dictionary, "EmbeddedFiles") : undefined;
      if (tree) await push(tree);
      while (pending) {
        await checkpoint(); const raw = (await stack.get(pending--))!.value;
        if (raw.kind === "ref") { if (await seen.get(BigInt(raw.objectNumber))) continue; await seen.set(BigInt(raw.objectNumber), 1n); }
        const branch = await resolve(raw); if (branch?.kind !== "dict") continue;
        const pairs = await resolve(dictGet(branch, "Names"));
        if (pairs?.kind === "array") for (let i = 0; i + 1 < pairs.items.length; i += 2) { const name = await resolve(pairs.items[i]); yield* spec(pairs.items[i + 1], name?.kind === "string" ? decodePdfString(name) : "attachment.bin"); }
        const kids = await resolve(dictGet(branch, "Kids"));
        if (kids?.kind === "array") for (let i = kids.items.length - 1; i >= 0; i--) await push(kids.items[i]!);
      }
      yield* associated(dictGet(root, "AF"));
    }
    if (!includePages) return;
    for await (const page of document.pages()) {
      yield* associated(dictGet(page.dict, "AF"));
      const annotations = await resolve(dictGet(page.dict, "Annots"));
      if (annotations?.kind === "array") for (const raw of annotations.items) {
        const annotation = await resolve(raw); if (annotation?.kind !== "dict") continue;
        const type = await resolve(dictGet(annotation, "Subtype"));
        if (type?.kind === "name" && type.decoded === "FileAttachment") yield* spec(dictGet(annotation, "FS"));
      }
    }
  }
  try {
    // Transfer size is independent of the inherited 8 MiB range cache budget.
    payloads = await PdfFileSource.fromStream(storage.fs, storage.directory, decode(), { signal, chunkBytes: 4 * 1024 * 1024 });
    for await (const output of outputs.objects()) {
      if (output.value.kind !== "dict") continue;
      const path = dictGet(output.value, "Path"), offset = dictGet(output.value, "Offset"), length = dictGet(output.value, "Length");
      if (path?.kind === "string" && offset?.kind === "number" && length?.kind === "number") {
        const name = decodePdfString(path);
        if (includeSentinel || name !== "-") yield { path: name, chunks: payloads.stream(offset.value, length.value, signal) };
      }
    }
  } catch (error) { failed = true; throw error; }
  finally {
    const results = await Promise.allSettled([payloads?.close(), names.close(), outputs.close(), stack.close(), backing.close()]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}
