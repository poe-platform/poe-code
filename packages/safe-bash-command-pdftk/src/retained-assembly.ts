import { assembleRetainedStructure } from "./retained-structure.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfMutableObjectStore, PdfNameIndex, PdfFileSource, createRetainedPageCopy, editRetainedDocument, cosArray, cosDict, cosNumber, cosString, decodePdfString, dictGet, type PdfRetainedDocument, type RetainedBookmark, type RetainedPageRotation } from "@poe-code/pdf-ast";
import { iteratePdftkRangeToken, type ExpandedPageSelection } from "./index.js";
import { retainedUnpack } from "./retained-unpack.js";
import type { PdftkArguments } from "./arguments.js";

type Input = PdftkArguments["inputs"][number];
type Storage = ConstructorParameters<typeof PdfMutableObjectStore>[0];
type Occurrence = { input: Input; fields: IntegerTable; pages: IntegerTable };

/** Copy selections one at a time, retaining only one active source graph. */
export async function assembleRetainedPdftk(primary: PdfRetainedDocument, storage: Storage, options: PdftkArguments, counts: ReadonlyMap<Input, number>, handles: ReadonlyMap<string, Input>, open: (input: Input) => Promise<PdfRetainedDocument>, signal: AbortSignal): Promise<{ document: PdfRetainedDocument; close(): Promise<void> }> {
  const backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const rotations = new PdfMutableObjectStore(storage, { signal }), attachments = new PdfMutableObjectStore(storage, { signal });
  const names = new PdfNameIndex(storage, Infinity, signal);
  const states = new Map<Input, { layers: IntegerTable; resources: IntegerTable; occurrences: IntegerTable; forms: Map<number, Occurrence> }>();
  const destinations = new Map<Input, IntegerTable>();
  const used = new Set<Input>(), rangeHandles = new Map([...handles].map(([handle, input]) => [handle, { pageCount: counts.get(input)! }]));
  const groups: Occurrence[] = [];
  const ancestorLevels = new IntegerTable(backing);
  let current: PdfRetainedDocument | undefined, currentInput: Input | undefined, copy: Awaited<ReturnType<typeof createRetainedPageCopy>> | undefined, edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  let structure: Awaited<ReturnType<typeof assembleRetainedStructure>> | undefined;
  let work = 0, attachmentCount = 0, failed = false;
  async function checkpoint() { signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); }
  async function document(input: Input) {
    if (currentInput !== input) { await current?.close(); current = undefined; currentInput = undefined; current = await open(input); currentInput = input; }
    return current!;
  }
  function* selections(): Generator<ExpandedPageSelection> {
    if (!options.opArgs.length && options.operation !== "shuffle") {
      for (const input of options.inputs) for (let pageNumber = 1; pageNumber <= counts.get(input)!; pageNumber++) yield { handle: input.handle, pageNumber };
    } else if (options.operation === "shuffle") {
      const ranges = options.opArgs.length ? options.opArgs : options.inputs.filter(input => counts.get(input)! > 0).map(input => input.handle);
      const iterators = ranges.map(arg => iteratePdftkRangeToken(arg, rangeHandles, options.inputs[0]!.handle));
      try { let pending = true; while (pending) { pending = false; for (const iterator of iterators) { const next = iterator.next(); if (!next.done) { pending = true; yield next.value; } } } }
      finally { for (const iterator of iterators) iterator.return(undefined); }
    } else for (const arg of options.opArgs) yield* iteratePdftkRangeToken(arg, rangeHandles, options.inputs[0]!.handle);
  }
  async function* sources() {
    let pageIndex = 0;
    for (const selection of selections()) {
      await checkpoint();
      const input = handles.get(selection.handle) ?? options.inputs[0]!, source = await document(input);
      let record = states.get(input);
      if (!record) { record = { layers: new IntegerTable(backing), resources: new IntegerTable(backing), occurrences: new IntegerTable(backing), forms: new Map() }; states.set(input, record); }
      used.add(input);
      const occurrence = Number(await record.occurrences.get(BigInt(selection.pageNumber)) ?? 0n);
      await record.occurrences.set(BigInt(selection.pageNumber), BigInt(occurrence + 1));
      let group = record.forms.get(occurrence);
      if (!group) { group = { input, fields: new IntegerTable(backing), pages: new IntegerTable(backing) }; record.forms.set(occurrence, group); groups.push(group); }
      await group.pages.set(BigInt(selection.pageNumber - 1), BigInt(pageIndex + 1));
      yield { document: source, formState: group.fields, layerState: record.layers, indices: [selection.pageNumber - 1], pageDestination: async (index: number) => { const position = await destinations.get(input)?.get(BigInt(index)); return position === undefined ? undefined : Number(position); }, resourceState: { has: async (index: number) => Boolean(await record.resources.get(BigInt(index))), add: async (index: number) => { await record.resources.set(BigInt(index), 1n); } } };
      if (selection.rotation) await rotations.allocate(cosArray([cosNumber(pageIndex), cosNumber(selection.rotation.degrees), cosNumber(selection.rotation.kind === "relative" ? 1 : 0)]));
      pageIndex++;
    }
  }
  async function* bookmarkEdits(): AsyncGenerator<RetainedBookmark> {
    // Each occurrence walks the source DFS independently of output page order.
    // Omitted nodes pass their nearest surviving ancestor's level to children.
    for (const group of groups) {
      const source = await document(group.input);
      for await (const bookmark of source.streamOutlineDetails()) {
        await checkpoint();
        const parentLevel = bookmark.level > 1 ? await ancestorLevels.get(BigInt(bookmark.level - 1)) ?? 0n : 0n;
        const page = bookmark.pageIndex === undefined ? undefined : await group.pages.get(BigInt(bookmark.pageIndex));
        const level = parentLevel + (page === undefined ? 0n : 1n);
        await ancestorLevels.set(BigInt(bookmark.level), level);
        if (page !== undefined) yield { title: bookmark.title, level: Number(level), pageNumber: Number(page) };
      }
    }
  }
  async function* rotationEdits(): AsyncGenerator<RetainedPageRotation> {
    for await (const object of rotations.objects()) {
      await checkpoint(); const value = object.value;
      if (value.kind !== "array" || value.items[0]?.kind !== "number" || value.items[1]?.kind !== "number" || value.items[2]?.kind !== "number") throw new Error("Invalid output rotation");
      yield { pageIndex: value.items[0].value, degrees: value.items[1].value, relative: value.items[2].value === 1 };
    }
  }
  async function* attachmentEdits() {
    for await (const object of attachments.objects()) {
      await checkpoint(); const name = object.value.kind === "dict" ? dictGet(object.value, "Filename") : undefined, filename = name?.kind === "string" ? decodePdfString(name) : "";
      if (object.stream) yield { filename, chunks: (async function* () { yield* object.stream!.chunks; })() };
    }
  }
  try {
    let position = 0;
    for (const selection of selections()) {
      await checkpoint();
      const input = handles.get(selection.handle) ?? options.inputs[0]!;
      let pages = destinations.get(input);
      if (!pages) { pages = new IntegerTable(backing); destinations.set(input, pages); }
      const index = BigInt(selection.pageNumber - 1);
      if (await pages.get(index) === undefined) await pages.set(index, BigInt(position));
      position++;
    }
    copy = await createRetainedPageCopy(sources(), storage, { signal, selectPageLabels: true, metadataSource: key => primary.streamInfoValue(key) });
    // Page attachments already travel with the copied pages; merge only catalog files.
    for (const input of used) {
      await checkpoint(); const source = await document(input);
      for await (const file of retainedUnpack(source, storage, ".", [], signal, true, false)) {
        const name = await names.intern(file.path); if (name.added) attachmentCount++;
        // The extractor supplies decoded chunks; size them on caller storage
        // before replacing a prior file with the same leaf name.
        const payload = await PdfFileSource.fromStream(storage.fs, storage.directory, file.chunks, { signal });
        let failed = false;
        try { await attachments.set({ objectNumber: name.index + 1, generationNumber: 0, value: cosDict({ Filename: cosString(file.path) }), stream: { length: payload.size, chunks: payload.stream(0, payload.size, signal) } }); }
        catch (error) { failed = true; throw error; }
        finally { await payload.close().catch(error => { if (!failed) throw error; }); }
      }
    }
    structure = await assembleRetainedStructure(await copy.openDocument(), storage, groups, document, signal);
    edited = await editRetainedDocument(structure.document, storage, { signal, rotations: rotationEdits(), bookmarks: bookmarkEdits(), ...(attachmentCount ? { appendAttachments: attachmentEdits() } : {}) });
    const result = edited, pages = copy, tags = structure;
    return { document: result.document, async close() { const results = await Promise.allSettled([result.close(), tags.close(), pages.close()]); for (const outcome of results) if (outcome.status === "rejected") throw outcome.reason; } };
  } catch (error) { failed = true; await Promise.allSettled([edited?.close(), structure?.close(), copy?.close()]); throw error; }
  finally {
    const results = await Promise.allSettled([current?.close(), rotations.close(), attachments.close(), names.close(), backing.close()]);
    if (!failed) for (const outcome of results) if (outcome.status === "rejected") { await Promise.allSettled([edited?.close(), structure?.close(), copy?.close()]); await Promise.reject(outcome.reason); }
  }
}
