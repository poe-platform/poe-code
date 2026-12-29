import {markdownTitleBlock} from "./markdown-title-block.js";
import {parseRetainedCommonMarkInlines} from "./retained-commonmark-inlines.js";
import {RetainedCommonMarkSyntax} from "./retained-commonmark-syntax.js";
import {mergeRetainedMetadata} from "./retained-metadata.js";
import {BackedText} from "./backed-text.js";
import {BackedTextSet} from "./backed-text-set.js";
import {RetainedOrigins} from "./retained-origins.js";
import {AstError} from "./ast.js";
import {PandocError} from "./errors.js";
import {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedSourceText, type SourceRange} from "./retained-source-text.js";
import {RetainedRtfAst} from "./retained-rtf-ast.js";
import {expandPandocTabs} from "./commonmark.js";
import {RetainedCommonMarkBlocks} from "./retained-commonmark-blocks.js";
import {assembleRetainedCommonMark} from "./retained-commonmark-document.js";
import {readRetainedYamlMetadata} from "./retained-yaml-metadata.js";
import {BackedJson} from "./backed-json.js";
import {readRetainedJson} from "./retained-json.js";
import {retainInput} from "./retained-input.js";
import type {ExecutionContext} from "./execution.js";
import type {InputSource, WorkingStorageOptions} from "./types.js";

/** Delimit a candidate YAML block; the YAML parser validates its contents.
 * Ordinary Markdown, including arbitrarily long first lines, stays backed. */
async function yamlMetadataEnvelope(source: RetainedSourceText, range: SourceRange, context: ExecutionContext): Promise<{yaml: SourceRange; end: number} | undefined> {
  const line = async (start: number) => {
    const end = await source.find({start, end: range.end}, "\n");
    return end < 0 ? undefined : {start, end};
  };
  const marker = async (range: SourceRange, closing = false) => {
    if (!await source.starts(range, "---") && !(closing && await source.starts(range, "..."))) return false;
    for (let i = range.start + 3; i < range.end; i++) {
      if (![" ", "\t"].includes(await source.unit(i))) return false;
      await context.cooperate();
    }
    return true;
  };
  if (!await source.starts(range, "---")) return;
  const first = await line(range.start);
  if (!first || !await marker(first)) return;
  const begin = first.end + 1; let start = begin;
  while (start < range.end) {
    const current = await line(start) ?? {start, end: range.end};
    if (await marker(current, true)) {
      return {yaml: {start: begin, end: start}, end: Math.min(current.end + 1, range.end)};
    }
    start = current.end + 1;
  }
  return;
}

/** Markdown source, YAML metadata and joined operands use caller storage. */
export async function readRetainedCommonMark(inputs: readonly InputSource[], context: ExecutionContext, working: WorkingStorageOptions,
  extensions: Readonly<Record<string, boolean>>, fileScope = false, onReaderError?: (error: PandocError) => void) {
  const cache = working.cacheBytes;
  if (cache !== undefined && (!Number.isSafeInteger(cache) || cache < 16384 || cache % 16384)) context.fail("E_OPTION", "Working storage cacheBytes must be a positive multiple of 16384");
  if (typeof working.directory !== "string" || !working.directory.startsWith("/")) context.fail("E_OPTION", "Working storage requires an absolute caller filesystem directory");
  const owner = {fs: working.fs, cwd: working.directory, env: {}, signal: context.signal ?? new AbortController().signal};
  const sourceStore = new PagedStorage(owner, cache === undefined ? undefined : cache / 16384), tape = new PagedStorage(owner, cache === undefined ? undefined : cache / 16384), nodes = new PagedStorage(owner, cache === undefined ? undefined : cache / 16384), wireStore = new PagedStorage(owner, cache === undefined ? undefined : cache / 16384);
  const combined = new PagedStorage(owner, cache === undefined ? undefined : cache / 16384);
  const stores = [sourceStore, tape, nodes, wireStore, combined]; let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {let error: unknown; for (const store of stores) {try {await store.close();} catch (reason) {error ??= reason;}} release(); if (error) throw error;})();
  const release = context.onClose(close);
  try {
    const source = new RetainedSourceText(sourceStore, units => context.cooperate(units));
    // Fixed-size operand descriptors stay backed, including joined source lines.
    const descriptors = tape.allocate(inputs.length * 32);
    const put = async (index: number, values: readonly number[]) => {
      const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
      values.forEach((value, offset) => view.setFloat64(offset * 8, value, true));
      await tape.write(descriptors + index * 32, bytes);
    };
    const get = async (index: number) => {
      const bytes = await tape.read(descriptors + index * 32, 32), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      return {start: view.getFloat64(0, true), end: view.getFloat64(8, true), line: view.getFloat64(16, true), blocks: view.getFloat64(24, true)};
    };
    let anyTabs = false;
    for (const [index, input] of inputs.entries()) {
      const start = source.length;
      context.charge("references", 1);
      await context.decodeUtf8To(retainInput("bytes" in input ? [input.bytes] : input.chunks, context, tape, ["inputBytes"], true), async chunk => {anyTabs ||= chunk.includes("\t"); await source.append([chunk]);}, [], false);
      context.charge("retainedBytes", (source.length - start) * 2);
      await put(index, [start, source.length, 1]);
    }
    let range = {start: 0, end: source.length};
    if (!fileScope) {
      const joinedStart = source.length; let line = 1;
      for (let index = 0; index < inputs.length; index++) {
        const part = await get(index);
        if (index) {context.charge("retainedBytes", 2); await source.append(["\n"]); line++;}
        await put(index, [part.start, part.end, line]);
        context.charge("retainedBytes", (part.end - part.start) * 2 + 2);
        for await (const chunk of source.chunks(part)) {
          await source.append([chunk]);
          for (const char of chunk) if (char === "\n") line++;
        }
        if (part.end === part.start || await source.unit(part.end - 1) !== "\n") {await source.append(["\n"]); line++;}
      }
      range = {start: joinedStart, end: source.length};
      context.charge("retainedBytes", (range.end - range.start) * 2);
      context.charge("retainedBytes", (range.end - range.start) * 3);
    }
    let readerIndex = 0;
    const sourceAt = async (line: number) => {
      if (fileScope) return readerIndex;
      let low = 0, high = inputs.length;
      while (low < high) {const middle = Math.floor((low + high) / 2); if ((await get(middle)).line <= line) low = middle + 1; else high = middle;}
      return Math.max(0, low - 1);
    };
    const originFor = (source: number) => {
      const input = inputs[source - 1]!;
      return fileScope ? input : {...input, source: input.source ?? `input[${source - 1}]`};
    };
    const sourceLocation = async (line: number, column: number) => {
      const index = await sourceAt(line), origin = originFor(index + 1);
      return origin.source ? `${origin.source}:${fileScope ? line : line - (await get(index)).line + 1}:${column}` : `${line}:${column}`;
    };
    const originStorage = new PagedStorage(owner, cache === undefined ? undefined : cache / 16384);
    const releaseOrigins = context.onClose(() => originStorage.close());
    const astOrigins = new RetainedOrigins(originStorage, units => context.cooperate(units)); astOrigins.clear();
    const origins = new RetainedOrigins(originStorage, units => context.cooperate(units)); origins.clear();
    const parse = async (range: SourceRange) => {
      try {
        astOrigins.clear(); origins.clear();
        if (anyTabs && (!fileScope || await source.find(range, "\t") !== -1)) {
          const expand = expandPandocTabs(), original = range;
          range = await source.append((async function* () {for await (const chunk of source.chunks(original)) yield expand(chunk);})());
          context.charge("retainedBytes", (range.end - range.start) * 2);
        }
        const ast = new RetainedRtfAst(nodes, units => context.cooperate(units));
        // Normalize only reader output, after hard-break recognition. The walk
        // and array cursors remain on caller storage, including nested inlines.
        const normalize = async (root: import("./retained-rtf-ast.js").RtfValue) => {
          await ast.walk(root, async (value, _depth, leaving) => {
            if (leaving || await ast.kind(value) !== "array") return;
            let previousSpace = false, duplicate = false;
            for await (const child of ast.children(value)) {
              const space = await ast.name(child) === "Space";
              if (space && previousSpace) {duplicate = true; break;}
              previousSpace = space;
            }
            if (!duplicate) return;
            const count = await ast.count(value); previousSpace = false;
            for (let i = 0; i < count; i++) {
              const child = (await ast.edge(value))!, space = await ast.name(child) === "Space";
              await ast.remove(value);
              if (!space || !previousSpace) await ast.push(value, child);
              previousSpace = space;
            }
          });
        };
        const title = await ast.object(), authors = await ast.array();
        if (extensions.pandoc_title_block) range = {start: await markdownTitleBlock(offset => source.unit(offset), range, context, async (name, value) => {
          const inlines = await parseRetainedCommonMarkInlines(new RetainedCommonMarkSyntax(source, value, context), tape, ast, context, extensions);
          const entry = await ast.tag("MetaInlines", inlines);
          if (name === "author") await ast.push(authors, entry);
          else await ast.push(title, await ast.value([name, entry]));
        }), end: range.end};
        if (await ast.count(authors)) await ast.push(title, await ast.value(["author", await ast.tag("MetaList", authors)]));
        await normalize(title);
        const wire = new BackedJson(wireStore, units => context.cooperate(units));
        await ast.write(title, wire);
        const keys = new BackedTextSet(tape, new BackedText(tape, units => context.cooperate(units)));
        // Later documents replace whole fields. Index their backed values once,
        // without copying the accumulated metadata for every block.
        const values = new IntegerTable(tape), order = new IntegerTable(tape);
        let keyCount = 0;
        const identity = (key: number) => keys.intern(() => wire.scalarChunks(key));
        const merge = async (root: number) => {
          const end = (await wire.describe(root)).end;
          for (let key = root + 32; key < end;) {
            const value = (await wire.describe(key)).end, id = BigInt(await identity(key));
            if (await values.get(id) === undefined) await order.set(BigInt(keyCount++), BigInt(key));
            await values.set(id, BigInt(value));
            key = (await wire.describe(value)).end;
          }
        };
        await merge(wire.rootPosition);
        const parser = new RetainedCommonMarkBlocks(source, tape, context, inputs[readerIndex]!.base, extensions, sourceLocation);
        await parser.parse(range, extensions.yaml_metadata_block === false ? undefined : async start => {
          const envelope = await yamlMetadataEnvelope(source, {start, end: range.end}, context);
          if (!envelope) return;
          const metadata = await readRetainedYamlMetadata(source, envelope.yaml, tape, wireStore, units => context.cooperate(units), async (chunks, target) => {
            const value = await source.append(chunks);
            let end = value.end;
            while (end > value.start && [" ", "\t"].includes(await source.unit(end - 1))) {end--; await context.cooperate();}
            if (end > value.start && await source.unit(end - 1) === "\n") {
              const parser = new RetainedCommonMarkBlocks(source, tape, context, inputs[readerIndex]!.base, extensions, sourceLocation);
              await parser.parse(value);
              const blocks = await assembleRetainedCommonMark(parser, ast, tape, context, extensions);
              await normalize(blocks);
              await ast.write(await ast.tag("MetaBlocks", blocks), target);
              return;
            }
            const range = await source.trim(value);
            const inlines = await parseRetainedCommonMarkInlines(new RetainedCommonMarkSyntax(source, range, context), tape, ast, context, extensions);
            await normalize(inlines);
            await ast.write(await ast.tag("MetaInlines", inlines), target);
          });
          try {await metadata.validate();}
          catch (error) {if (error instanceof AstError) throw new PandocError(error.code, "convert", error.message, undefined, error.path); throw error;}
          await merge(metadata.tree.rootPosition);
          return metadata.parsed ? envelope.end : undefined;
        });
        const blocks = await assembleRetainedCommonMark(parser, ast, tape, context, {...extensions,
          citations: extensions.citations ?? (await keys.has("bibliography") || await keys.has("references"))}, async (target, line) => {await astOrigins.seed(target.position, await sourceAt(line) + 1);});
        await normalize(blocks);
        return await readRetainedJson(async tree => {
          const copy = async (root: number) => {
            let position = root, closing = false;
            for (;;) {
              const header = await wire.describe(position);
              if (!closing) {
                await tree.begin(header.kind);
                if (header.kind === "object" || header.kind === "array") {
                  if (header.children) {position += 32; continue;}
                } else for await (const chunk of wire.scalarChunks(position)) await tree.text(chunk);
              }
              await tree.end();
              if (position === root) break;
              const parent = await wire.describe(header.parent);
              closing = header.end === parent.end;
              position = closing ? header.parent : header.end;
            }
          };
          await tree.begin("object"); await tree.key("pandoc-api-version"); await tree.value([1, 23, 1, 2]);
          await tree.key("meta"); await tree.begin("object");
          for (let index = 0; index < keyCount; index++) {
            const key = Number((await order.get(BigInt(index)))!);
            await copy(key);
            await copy(Number((await values.get(BigInt(await identity(key))))!));
          }
          await tree.end();
          await tree.key("blocks"); await ast.write(blocks, tree, async (value, position) => {const source = await astOrigins.source(value.position); if (source) await origins.seed(position, source);}); await tree.end();
        }, context, working, false);
      } catch (error) {
        if (error instanceof PandocError && error.code !== "E_IO" && error.code !== "E_CANCELLED") {
          const parts = error.location?.split(":") ?? [], line = Number(parts[0]);
          const numeric = parts.length === 2 && Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(Number(parts[1]));
          const index = numeric ? await sourceAt(line) : readerIndex, origin = originFor(index + 1);
          // Session.call latches its first failure; expose qualified reader errors
          // to the outer API boundary without mutating that failure.
          if (origin.source) onReaderError?.(new PandocError(error.code, "convert", error.message, error.format,
            numeric ? `${origin.source}:${line - (await get(index)).line + 1}:${parts[1]}` : `${origin.source}:${error.location ?? "1:1"}`));
        }
        throw error;
      }
    };
    let document;
    if (!fileScope || inputs.length === 1) document = await parse(range);
    else {
      const encoder = new TextEncoder();
      const empty = encoder.encode('{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[]}');
      let metadata = await readRetainedJson({bytes: empty}, context, working, false, false);
      const text = new BackedText(tape, units => context.cooperate(units)), keys = new BackedTextSet(tape, text);
      const begin = combined.allocate(0); let length = 0, count = 0;
      const append = async (bytes: Uint8Array) => {await combined.append(bytes); length += bytes.length;};
      await append(encoder.encode("["));
      try {
        for (readerIndex = 0; readerIndex < inputs.length; readerIndex++) {
          const descriptor = await get(readerIndex), part = await parse(descriptor);
          try {
            const blocks = (await part.tree.property(part.tree.rootPosition, "blocks"))!;
            const blockCount = (await part.tree.describe(blocks)).children;
            await put(readerIndex, [descriptor.start, descriptor.end, 1, blockCount]);
            context.charge("references", blockCount);
            for await (const block of part.tree.children(blocks)) {
              if (count++) await append(encoder.encode(","));
              for await (const bytes of part.tree.chunks(block, part.order)) await append(bytes);
            }
            const root = (await part.tree.property(part.tree.rootPosition, "meta"))!;
            const end = (await part.tree.describe(root)).end;
            for (let key = root + 32; key < end;) {
              const value = (await part.tree.describe(key)).end;
              const range = await text.from(part.tree.scalarChunks(key));
              if (await keys.has(range)) {
                let name = ""; for await (const chunk of text.chunks(range)) name += chunk;
                context.report({code: "W_METADATA_CONFLICT", operation: "convert", message: `Later metadata replaces ${name}`, location: `input[${readerIndex}].metadata.${name}`});
              } else {context.charge("references", 1); await keys.add(range);}
              key = (await part.tree.describe(value)).end;
            }
            const next = await mergeRetainedMetadata(metadata, {tree: part.tree, root, typed: true}, context, working);
            await metadata.close(); metadata = next;
          } finally {await part.close();}
        }
        await append(encoder.encode("]"));
        document = await readRetainedJson({chunks: (async function* () {
          yield encoder.encode('{"pandoc-api-version":[1,23,1,2],"meta":');
          yield* metadata.tree.chunks((await metadata.tree.property(metadata.tree.rootPosition, "meta"))!, metadata.order);
          yield encoder.encode(',"blocks":');
          for (let offset = 0; offset < length; offset += 16384) yield await combined.read(begin + offset, Math.min(16384, length - offset));
          yield encoder.encode("}");
        })()}, context, working, false, false);
      } finally {await metadata.close();}
      origins.clear();
      const blocks = (await document.tree.property(document.tree.rootPosition, "blocks"))!;
      let index = 0, remaining = (await get(0)).blocks;
      for await (const block of document.tree.children(blocks)) {
        while (!remaining) remaining = (await get(++index)).blocks;
        remaining--;
        const end = (await document.tree.describe(block)).end;
        for (let node = block; node < end;) {
          const header = await document.tree.describe(node);
          if (header.kind === "object") {
            const tag = await document.tree.property(node, "t");
            if (tag !== undefined && await document.tree.smallText(tag, 5) === "Image") {
              let target = (await document.tree.property(node, "c"))! + 32;
              for (let i = 0; i < 2; i++) target = (await document.tree.describe(target)).end;
              await origins.seed(target + 32, index + 1);
            }
          }
          node = header.kind === "array" || header.kind === "object" ? node + 32 : header.end;
          await context.cooperate();
        }
      }
    }
    await close(); return {...document, referencesAggregated: fileScope && inputs.length > 1, origins, originFor, async closeResources() {
      try {await originStorage.close();} finally {releaseOrigins();}
    }};
  } catch (error) {try {await close();} catch { /* Preserve the conversion failure. */ } throw error;}
}
