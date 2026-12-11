import {PagedStorage} from "@poe-code/safe-fs/storage";
import {BackedJson} from "./backed-json.js";
import {readRetainedEpubBook} from "./epub-retained-book.js";
import {readRetainedJson} from "./retained-json.js";
import {PandocError} from "./errors.js";
import type {RtfValue} from "./retained-rtf-ast.js";
import type {RetainedAstUsage} from "./retained-ast-budgets.js";
import type {ExecutionContext} from "./execution.js";
import type {InputSource, WorkingStorageOptions} from "./types.js";

/** Retire the temporary wire tape before publication. The validated document,
 * archive and caller-backed resource index remain owned until writers finish. */
export async function readRetainedEpubDocument(input: InputSource, context: ExecutionContext, working: WorkingStorageOptions) {
  const owner = {fs: working.fs, cwd: working.directory, env: {}, signal: context.signal ?? new AbortController().signal};
  const pages = working.cacheBytes === undefined ? undefined : working.cacheBytes / 16384;
  const storage = new PagedStorage(owner, pages), wire = new PagedStorage(owner, pages);
  let book: Awaited<ReturnType<typeof readRetainedEpubBook>> | undefined;
  let document: Awaited<ReturnType<typeof readRetainedJson>> | undefined, closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    let failure: {reason: unknown} | undefined;
    for (const resource of [document, book?.archive, wire, storage]) try {await resource?.close();} catch (reason) {failure ??= {reason};}
    release(); if (failure) throw failure.reason;
  })();
  const release = context.onClose(close);
  try {
    if ("bytes" in input) {context.charge("inputBytes", input.bytes.length); context.charge("compressedBytes", input.bytes.length);}
    book = await readRetainedEpubBook(input, storage, context);
    // XHTML produces the internal AST: convert only contextual enum positions
    // to Pandoc wire constructors during serialization, leaving authored
    // strings untouched and avoiding a separate caller-backed tree walk.
    const ast = book.ast;
    const enumeration = async (tuple: RtfValue, index: number) => {
      const source = (await ast.at(tuple, index))!;
      if (await ast.kind(source) !== "string") return;
      const value = await ast.object();
      await ast.push(value, await ast.value(["t", source]));
      await ast.set(tuple, index, value);
    };
    const rows = async (value: RtfValue) => {
      for await (const row of ast.children(value)) for await (const cell of ast.children((await ast.at(row, 1))!)) await enumeration(cell, 1);
    };
    const wireEnums = async (node: RtfValue, name: string) => {
      if (name !== "Table" && name !== "OrderedList") return;
      const content = (await ast.content(node))!;
      if (name === "OrderedList") {
        const attributes = (await ast.at(content, 0))!;
        await enumeration(attributes, 1); await enumeration(attributes, 2);
      } else {
        for await (const column of ast.children((await ast.at(content, 2))!)) await enumeration(column, 0);
        for (const index of [3, 5]) await rows((await ast.at((await ast.at(content, index))!, 1))!);
        for await (const body of ast.children((await ast.at(content, 4))!)) {
          await rows((await ast.at(body, 2))!); await rows((await ast.at(body, 3))!);
        }
      }
    };
    const tree = new BackedJson(wire, units => context.cooperate(units));
    await tree.begin("object"); await tree.key("pandoc-api-version"); await tree.value([1, 23, 1, 2]);
    await tree.key("meta"); await book.ast.write(book.metadata, tree, undefined, wireEnums);
    await tree.key("blocks"); await book.ast.write(book.blocks, tree, undefined, wireEnums); await tree.end();
    document = await readRetainedJson({chunks: tree.chunks()}, context, working, false);
    const reserve = async (usage?: RetainedAstUsage, aggregate = false): Promise<void> => {
      let total = 0, nodes = usage?.nodes, text = usage?.text;
      const node = (path: string, count = 1, reserve = true) => {
        if (nodes === undefined) return;
        if (nodes + count > context.limits.nodes) throw new PandocError("E_LIMIT", "convert", `${path}: AST budget exceeded`, undefined, path);
        if (reserve) {nodes += count; if (!aggregate) context.charge("nodes", count);}
      };
      const string = (path: string, length: number) => {
        if (text === undefined) return;
        text += length;
        if (text > context.limits.text) throw new PandocError("E_LIMIT", "convert", `${path}: AST budget exceeded`, undefined, path);
        if (!aggregate) context.charge("text", length);
        context.charge("retainedBytes", length * 2);
      };
      node("$.resources", book!.resourceCount, false);
      let index = 0;
      for await (const id of book!.mediaParts) {
        const path = `$.resources[${index++}]`;
        node(path); node(path); string(path, 2); node(path + ".id"); string(path + ".id", id.length);
        node(path); string(path, 5); node(path + ".bytes");
        const record = (await book!.archive.partRecord(id))!;
        const length = record.length;
        total += length;
        if (!Number.isSafeInteger(total) || total > context.limits.resourceBytes) throw new PandocError("E_LIMIT", "convert", `${path}.bytes: AST budget exceeded`, undefined, `${path}.bytes`);
        if (!aggregate) {context.charge("resourceBytes", length); context.charge("resources", 1);}
        context.charge("retainedBytes", length); await context.cooperate();
      }
      for (const [key, length] of [["language", book!.language ? (await book!.ast.range(book!.language)).units : undefined], ["direction", book!.direction?.length]] as const) {
        if (length === undefined) continue;
        node("$"); string("$", key.length); node("$." + key); string("$." + key, length);
      }
    };
    await reserve(document.normalizedUsage); await wire.close();
    const get = async (id: string) => {
      if (!await book!.mediaParts.has(id)) return undefined;
      const record = await book!.archive.partRecord(id);
      if (!record || record instanceof Uint8Array) throw new PandocError("E_IO", "convert", "Missing retained EPUB media");
      return {identity: record.position, chunks: () => book!.archive.partChunks(record)};
    };
    const sidecars = {...(book.language ? {language: async function* () {yield* book!.ast.text.chunks(await book!.ast.range(book!.language!));}} : {}), ...(book.direction ? {direction: book.direction} : {})};
    const ids = (async function* () {
      for await (const id of book!.mediaParts) {
        const record = await book!.archive.partRecord(id);
        if (!record || record instanceof Uint8Array) throw new PandocError("E_IO", "convert", "Missing retained EPUB media");
        yield {id, identity: record.position};
      }
    })();
    return {document, sidecars, resources: {count: book.resourceCount, ids, maxIdLength: book.maxIdLength, reserve, get}, close};
  } catch (error) {await close().catch(() => {}); throw error;}
}
