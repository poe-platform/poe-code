import { readPdfDictionaryValue } from "../content/stored-dictionary.js";
import { listenForAbort } from "@poe-code/safe-fs/contracts";
import { dictGet, type ByteSpan, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfError } from "../errors.js";
import type { PdfFileSource } from "../source.js";
import { CosRangeLexer, isPdfDelimiter, isPdfWhitespace } from "./lexer.js";
import { StoredMetadataStack, appendStoredRecord } from "../content/stored-record.js";
import { parseValueSteps, type ValueArrayStorage, type ValueContainer } from "./value-parser.js";
import { parsedValueMemory } from "./parsed-memory.js";

type RangeSource = Pick<PdfFileSource, "size" | "chunkBytes" | "read" | "stream" | "retainMemory" | "memoryBudget"> & Partial<Pick<PdfFileSource, "releaseMemory">>;

export interface ParseCosRangeOptions extends ValueArrayStorage {
  /** Recover damaged stream lengths at the first endstream, as QPDF does. */
  readonly streamRecovery?: "qpdf";
  /** Report tolerated syntax damage without changing recovery behavior. */
  readonly onWarning?: ((message: string) => void) | undefined;
  /** Bound unknown keyword spellings without changing recognition or source spans. */
  readonly compactKeywords?: boolean;
  /** Bound numeric spelling scratch; long raw spellings become equivalent canonical numbers. */
  readonly compactNumbers?: boolean;
  /** @internal Distinguish caller storage failures from recoverable PDF syntax. */
  readonly onBackingError?: (error: unknown) => void;
  /** Exclusive direct-value boundary, used for object-stream members. */
  readonly end?: number;
  readonly recovery?: "strict" | "repair";
  readonly maxRecursionDepth?: number;
  readonly maxTokenBytes?: number;
  readonly maxNodes?: number;
  readonly signal?: AbortSignal;
  /** Resolve /Length through the caller's object index, without scanning payloads. */
  readonly resolveLength?: (reference: PdfCosRef, signal?: AbortSignal) => Promise<number | undefined>;
}

export interface PdfRangeObject {
  /** Editable stores remember completed decoding for compatibility normalization. */
  readonly decoded?: boolean;
  readonly objectNumber: number;
  readonly generationNumber: number;
  /** Stream objects retain their dictionary here and their payload range below. */
  readonly value: PdfCosNode;
  readonly stream?: ByteSpan;
  readonly span: ByteSpan;
}

function limit(value: number | undefined, name: string): number {
  const result = value ?? Infinity;
  if (result !== Infinity && (!Number.isSafeInteger(result) || result < 0)) throw new RangeError(`Invalid ${name}`);
  return result;
}

async function byteAt(source: RangeSource, offset: number, signal?: AbortSignal): Promise<number | undefined> {
  if (offset < 0 || offset >= source.size) return undefined;
  return (await source.read(offset, 1, signal))[0];
}

// Probe only a fixed keyword, rather than lexing an arbitrarily large binary
// token when an incorrect /Length points into the middle of a payload.
async function keywordAt(source: RangeSource, offset: number, word: string, signal?: AbortSignal): Promise<number | undefined> {
  const lexer = new CosRangeLexer(source, { start: offset, ...(signal ? { signal } : {}) });
  try {
    await lexer.skipWhitespaceAndComments();
    let position = lexer.offset;
    for (let i = 0; i < word.length; i++) {
      if (await byteAt(source, position++, signal) !== word.charCodeAt(i)) return undefined;
    }
    const after = await byteAt(source, position, signal);
    return after === undefined || isPdfWhitespace(after) || isPdfDelimiter(after) ? position : undefined;
  } finally { lexer.close(); }
}

async function findEndstream(source: RangeSource, start: number, end: number, signal?: AbortSignal, streamRecovery?: ParseCosRangeOptions["streamRecovery"]): Promise<number> {
  const marker = "endstream";
  let matched = 0;
  let position = start;
  let first = -1;
  let turns = 0;
  for await (const bytes of source.stream(start, end - start, signal)) {
    for (const byte of bytes) {
      matched = byte === marker.charCodeAt(matched) ? matched + 1 : byte === marker.charCodeAt(0) ? 1 : 0;
      position++;
      if (matched === marker.length) {
        const offset = position - marker.length;
        if (streamRecovery === "qpdf") {
          const after = await byteAt(source, position, signal);
          if (after === undefined || isPdfWhitespace(after) || isPdfDelimiter(after)) return offset;
          matched = 0;
          continue;
        }
        if (first < 0) first = offset;
        if (await keywordAt(source, position, "endobj", signal) !== undefined) return offset;
        matched = 0;
      }
    }
    if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
  }
  return first;
}

async function resolveStreamLength(entry: PdfCosNode | undefined, options: ParseCosRangeOptions): Promise<number | undefined> {
  if (entry?.kind === "number") return entry.value;
  const resolve = options.resolveLength;
  if (entry?.kind !== "ref" || !resolve) return undefined;
  const { signal } = options;
  if (!signal) return resolve(entry);
  signal.throwIfAborted();
  let dispose = () => {};
  const cancelled = new Promise<never>((ignored, reject) => {
    dispose = listenForAbort(signal, () => reject(signal.reason));
  });
  const pending = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return resolve(entry, signal);
  });
  try { return await Promise.race([pending, cancelled]); }
  finally { dispose(); }
}

async function readValue(lexer: CosRangeLexer, depth: number, nodes: number, options: ParseCosRangeOptions): Promise<PdfCosNode | undefined> {
  const { signal } = options;
  const work = parseValueSteps(lexer, depth, options.recovery === "repair", nodes, options);
  const containers = options.containerStorage ? new StoredMetadataStack<ValueContainer>(options.containerStorage,signal) : undefined;
  let value: PdfCosNode | undefined;
  const retained = lexer.retainedMemory;
  let complete = false;
  let turns = 0, yieldedAt = performance.now();
  try {
    let step = work.next();
    while (!step.done) {
      signal?.throwIfAborted();
      const request = step.value;
      if (request && request !== "token" && (request.kind === "array-append" || request.kind === "dictionary-append")) {
        let position: number;
        try { position = await appendStoredRecord(request.kind === "array-append" ? options.arrayStorage! : options.dictionaryStorage!, request.kind === "array-append" ? request.node : request.entry, request.previous, signal); }
        catch (error) { options.onBackingError?.(error); throw error; }
        step = work.next(position);
      } else if(request && request !== "token" && (request.kind === "container-push" || request.kind === "container-pop")) {
        let container: ValueContainer | undefined;
        try {if(request.kind === "container-push") await containers!.push(request.container); else container=await containers!.pop();}
        catch(error){options.onBackingError?.(error);throw error;}
        step=work.next(container);
      } else if (request === "token") {
        const token = lexer.nextToken();
        step = work.next(token instanceof Promise ? await token : token);
      } else step = request === undefined ? work.next() : work.next(request);
      // Small indexed objects must not each pay a timer tick. Long values still
      // return control regularly, even with cached reads or a frozen worker clock.
      if (++turns % 64 === 0 && (turns % 4096 === 0 || performance.now() - yieldedAt >= 8)) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        yieldedAt = performance.now();
      }
    }
    value = step.value;
    signal?.throwIfAborted();
    complete = true;
  } finally {
    work.return(undefined);
    if (!complete) lexer.releaseMemory(lexer.retainedMemory - retained);
  }
  return value;
}

/** Read a direct COS value (for example a trailer or object-stream member). */
export async function parseCosRangeValue(source: Pick<PdfFileSource, "size" | "chunkBytes" | "read"> & Partial<Pick<PdfFileSource, "retainMemory" | "releaseMemory" | "memoryBudget">>, offset: number, options: ParseCosRangeOptions = {}): Promise<{ value: PdfCosNode | undefined; offset: number }> {
  const depth = limit(options.maxRecursionDepth, "maxRecursionDepth");
  const nodes = limit(options.maxNodes, "maxNodes");
  const maxTokenBytes = limit(options.maxTokenBytes, "maxTokenBytes");
  const lexer = new CosRangeLexer(source, { compactNumbers: options.compactNumbers ?? false, compactKeywords: options.compactKeywords ?? false, ...(options.onBackingError ? { onBackingError: options.onBackingError } : {}), start: offset, ...(options.end === undefined ? {} : { end: options.end }), maxTokenBytes, ...(options.signal ? { signal: options.signal } : {}) });
  try {
    const value = await readValue(lexer, depth, nodes, options);
    if (value && lexer.retainedMemory) parsedValueMemory.set(value, { source, bytes: lexer.retainedMemory });
    return { value, offset: lexer.offset };
  } catch (error) { lexer.releaseMemory(lexer.retainedMemory); throw error; }
  finally { lexer.close(); }
}

/** Parse one indexed indirect object without retaining the file or its stream
 * payload. Structural nodes are bounded by maxNodes, maxTokenBytes and depth;
 * input windows use the caller's retained source cache. The caller owns source. */
export async function parseCosRangeObject(source: RangeSource, offset: number, options: ParseCosRangeOptions = {}): Promise<PdfRangeObject> {
  const depth = limit(options.maxRecursionDepth, "maxRecursionDepth");
  const nodes = limit(options.maxNodes, "maxNodes");
  const tokenBytes = limit(options.maxTokenBytes, "maxTokenBytes");
  const { signal } = options;
  signal?.throwIfAborted();
  const lexer = new CosRangeLexer(source, { compactNumbers: options.compactNumbers ?? false, compactKeywords: options.compactKeywords ?? false, ...(options.onBackingError ? { onBackingError: options.onBackingError } : {}), start: offset, maxTokenBytes: tokenBytes, ...(signal ? { signal } : {}) });
  try {
    const object = await lexer.nextToken();
    const generation = await lexer.nextToken();
    const keyword = await lexer.nextToken();
    if (object?.kind !== "number" || generation?.kind !== "number" || keyword?.kind !== "keyword" || keyword.value !== "obj" ||
        !Number.isSafeInteger(object.value) || object.value < 0 || !Number.isSafeInteger(generation.value) || generation.value < 0) {
      throw new PdfError("E_PARSE", `Malformed indirect object header at byte offset ${offset}`);
    }
    const value = await readValue(lexer, depth, nodes, options);
    signal?.throwIfAborted();
    if (!value) throw new PdfError("E_PARSE", `Empty indirect object ${object.value} at offset ${offset}`);
    let end = lexer.offset;
    let stream: ByteSpan | undefined;
    if (value.kind === "dict") {
      const afterKeyword = await keywordAt(source, end, "stream", signal);
      if (afterKeyword !== undefined) {
        let start = afterKeyword;
        let lineEnd = start;
        let first = await byteAt(source, lineEnd, signal);
        // Stop at the first line ending: all following bytes belong to the payload.
        while (first === 32 || first === 9) {
          first = await byteAt(source, ++lineEnd, signal);
          if ((lineEnd - start) % 4096 === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
          }
        }
        if (first === 13 || first === 10) {
          if (lineEnd !== start) options.onWarning?.(`Recovered stream whitespace at byte offset ${start}`);
          start = lineEnd + (first === 13 && await byteAt(source, lineEnd + 1, signal) === 10 ? 2 : 1);
        }
        let entry: PdfCosNode | undefined;
        try { entry=value.storedEntries ? await readPdfDictionaryValue(value,"Length",signal,{preserveDeferred:true}) : dictGet(value,"Length"); }
        catch(error){options.onBackingError?.(error);throw error;}
        const length = await resolveStreamLength(entry, options);
        let endobj: number | undefined;
        signal?.throwIfAborted();
        if (length !== undefined && Number.isSafeInteger(length) && length >= 0 && length <= source.size - start) {
          const candidate = await keywordAt(source, start + length, "endstream", signal);
          if (candidate !== undefined) { stream = { start, end: start + length }; end = candidate; }
          else {
            // Probe only the declared boundary; never search later objects for endobj.
            const objectEnd = await keywordAt(source, start + length, "endobj", signal);
            if (objectEnd !== undefined) {
              endobj = objectEnd - "endobj".length;
            }
          }
        }
        if (!stream) {
          options.onWarning?.(`Recovered stream length at byte offset ${start}`);
          const marker = await findEndstream(source, start, endobj ?? source.size, signal, options.streamRecovery);
          if (marker < 0 && endobj === undefined) throw new PdfError("E_PARSE", "Missing endstream keyword in PDF stream object");
          let dataEnd = marker < 0 ? endobj! : marker;
          const last = marker < 0 ? undefined : await byteAt(source, marker - 1, signal);
          if (last === 10 && await byteAt(source, marker - 2, signal) === 13) dataEnd -= 2;
          else if (last === 10 || last === 13) dataEnd--;
          stream = { start, end: Math.max(start, dataEnd) };
          end = marker < 0 ? endobj! : marker + 9;
        }
      }
    }
    signal?.throwIfAborted();
    if (lexer.retainedMemory) parsedValueMemory.set(value, { source, bytes: lexer.retainedMemory });
    return { objectNumber: object.value, generationNumber: generation.value, value,
      ...(stream ? { stream } : {}), span: { start: object.span.start, end } };
  } catch (error) { lexer.releaseMemory(lexer.retainedMemory); throw error; }
  finally { lexer.close(); }
}
