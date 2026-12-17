import { PdfMemoryArena, type PdfMemoryBudget } from "../memory-budget.js";
import { repairCandidateSteps } from "./repair-scanner.js";
import { parseValueSteps } from "./value-parser.js";
import { drainWork } from "../work.js";
import { assertDecodedByteBudget } from "./limits.js";
import {
  decodePdfString,
  dictGet,
  dictSet,
  type PdfCosArray,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosRef,
  type PdfCosStream,
  type PdfEncryptionState,
  type PdfIndirectObject,
  type PdfRevision,
  type PdfXRefEntry,
} from "../ast.js";
import { PdfError } from "../errors.js";
import { decodeStreamObject } from "./filters.js";
import { CosByteLexer, isPdfDelimiter, isPdfWhitespace, type CosToken } from "./lexer.js";
import { authenticateStandardEncryption, decryptCosDocumentSteps } from "./security.js";

export interface ParseCosOptions {
  /** Retained parser arenas belong to the caller until memoryBudget.close(). */
  readonly memoryBudget?: PdfMemoryBudget | undefined;
  /** Recover damaged stream lengths at the first endstream, as QPDF does. */
  readonly streamRecovery?: "qpdf";
  /** Match qpdf: unknown xref entries are null; recovery replaces dangling roots with discovered catalogs. */
  readonly xrefMode?: "qpdf";
  /** Report tolerated syntax damage without changing recovery behavior. */
  readonly onWarning?: ((message: string) => void) | undefined;
  readonly encryptionKey?: Uint8Array | undefined;
  readonly password?: string | Uint8Array | undefined;
  readonly recovery?: "strict" | "repair" | undefined;
  readonly maxObjects?: number | undefined;
  readonly maxDecompressedBytes?: number | undefined;
  readonly maxRecursionDepth?: number | undefined;
}

export class ParsedCosDocument {
  colorProfiles?: import("../content/icc-color.js").PdfColorProfiles | undefined;
  readonly memory: PdfMemoryArena | undefined;
  /** Report recoverable calculator errors while evaluating content. */
  onWarning?: ((message: string) => void) | undefined;
  version: string;
  readonly bytes: Uint8Array;
  readonly objects: Map<number, PdfIndirectObject>;
  readonly revisions: readonly PdfRevision[];
  trailer: PdfCosDict | undefined;
  rootRef: PdfCosRef;
  infoRef?: PdfCosRef | undefined;
  encryptRef?: PdfCosRef | undefined;
  idArray?: PdfCosArray | undefined;
  encryption?: PdfEncryptionState | undefined;
  /** Destructive edits must not retain obsolete objects or earlier file revisions. */
  requiresFullRewrite = false;
  readonly maxDecompressedBytes: number;
  private readonly maxRecursionDepth: number;

  constructor(params: {
    memory?: PdfMemoryArena | undefined;
    version: string;
    bytes: Uint8Array;
    objects: Map<number, PdfIndirectObject>;
    revisions: readonly PdfRevision[];
    rootRef: PdfCosRef;
    infoRef?: PdfCosRef | undefined;
    encryptRef?: PdfCosRef | undefined;
    idArray?: PdfCosArray | undefined;
    encryption?: PdfEncryptionState | undefined;
    maxDecompressedBytes?: number | undefined;
    maxRecursionDepth?: number | undefined;
  }) {
    this.memory = params.memory;
    this.version = params.version;
    this.bytes = params.bytes;
    this.objects = params.objects;
    this.revisions = params.revisions;
    this.trailer = params.revisions[0]?.trailer;
    this.rootRef = params.rootRef;
    this.infoRef = params.infoRef;
    this.encryptRef = params.encryptRef;
    this.idArray = params.idArray;
    this.encryption = params.encryption;
    this.maxDecompressedBytes = params.maxDecompressedBytes ?? Infinity;
    this.maxRecursionDepth = params.maxRecursionDepth ?? Infinity;
  }

  get maxObjectNumber(): number {
    let max = 0;
    for (const num of this.objects.keys()) {
      if (num > max) max = num;
    }
    return max;
  }

  getObject(objectNumber: number): PdfCosNode | undefined {
    return this.objects.get(objectNumber)?.value;
  }

  setObject(objectNumber: number, value: PdfCosNode, generationNumber = 0): void {
    this.memory?.retain(256);
    this.objects.set(objectNumber, {
      objectNumber,
      generationNumber,
      value,
    });
  }

  allocateObject(value: PdfCosNode): PdfCosRef {
    const objectNumber = this.maxObjectNumber + 1;
    this.setObject(objectNumber, value, 0);
    return { kind: "ref", objectNumber, generationNumber: 0 };
  }

  resolve(node: PdfCosNode | undefined, depth = 0): PdfCosNode | undefined {
    const visited = new Set<number>();
    while (node) {
      if (depth > this.maxRecursionDepth) {
        throw new PdfError("E_CAPABILITY", "PDF indirect reference recursion limit exceeded");
      }
      if (node.kind !== "ref") return node;
      // Like PDF.js XRef's pending references, this state belongs to one lookup.
      if (visited.has(node.objectNumber)) {
        throw new PdfError("E_PARSE", "Circular PDF indirect reference");
      }
      visited.add(node.objectNumber);
      node = this.objects.get(node.objectNumber)?.value;
      depth++;
    }
    return undefined;
  }

  resolveDict(node: PdfCosNode | undefined): PdfCosDict | undefined {
    const resolved = this.resolve(node);
    if (resolved?.kind === "dict") return resolved;
    if (resolved?.kind === "stream") return resolved.dict;
    return undefined;
  }

  resolveArray(node: PdfCosNode | undefined): PdfCosArray | undefined {
    const resolved = this.resolve(node);
    return resolved?.kind === "array" ? resolved : undefined;
  }

  getDecodedStream(objectNumber: number): Uint8Array | undefined {
    const obj = this.getObject(objectNumber);
    if (!obj || obj.kind !== "stream") return undefined;
    return this.decodeStream(obj);
  }

  decodeStream(stream: PdfCosStream): Uint8Array {
    if (stream.decodedBytes) {
      assertDecodedByteBudget(stream.decodedBytes.byteLength, this.maxDecompressedBytes);
      return stream.decodedBytes;
    }
    const decoded = decodeStreamObject(stream, this.maxDecompressedBytes, n => this.resolve(n), false, this.memory);
    assertDecodedByteBudget(decoded.byteLength, this.maxDecompressedBytes);
    (stream as { decodedBytes?: Uint8Array }).decodedBytes = decoded;
    return decoded;
  }

  getInfoString(key: string): string | undefined {
    if (!this.infoRef) return undefined;
    const dict = this.resolveDict(this.infoRef);
    if (!dict) return undefined;
    const val = this.resolve(dictGet(dict, key));
    if (!val) return undefined;
    if (val.kind === "string") {
      return decodePdfString(val);
    }
    if (val.kind === "name") {
      return val.decoded;
    }
    return undefined;
  }
}

function* parseNodeFromLexerSteps(lexer: CosByteLexer, bytes: Uint8Array, maxDepth: number, repair = false, onWarning?: ParseCosOptions["onWarning"], xref?: ReadonlyMap<number, PdfXRefEntry>, streamRecovery?: ParseCosOptions["streamRecovery"], memory?: PdfMemoryArena): Generator<void, PdfCosNode | undefined, void> {
  const work = parseValueSteps(lexer, maxDepth, repair, Infinity, { onWarning });
  try {
    let step = work.next();
    while (!step.done) {
      if (step.value === undefined) {
        yield;
        step = work.next();
      } else {
        if (step.value !== "token" && step.value.kind !== "dict") throw new TypeError("Stored values require asynchronous parsing");
        step = work.next(step.value === "token" ? lexer.nextToken() : parseDictionaryStream(step.value, lexer, bytes, onWarning, xref, streamRecovery, memory));
      }
    }
    return step.value;
  } finally { work.return(undefined); }
}

function resolveIndirectIntegerFromBytes(
  bytes: Uint8Array,
  objectNumber: number,
  generationNumber: number,
  xref?: ReadonlyMap<number, PdfXRefEntry>, memory?: PdfMemoryArena
): number | undefined {
  // Only the active xref identifies an object: matching text may be a suffix,
  // an obsolete revision, or bytes inside a stream.
  const entry = xref?.get(objectNumber);
  if (entry?.type !== "uncompressed" || entry.generationNumber !== generationNumber ||
      entry.offset === undefined || !Number.isSafeInteger(entry.offset) || entry.offset < 0 || entry.offset >= bytes.length) return undefined;
  const lex = new CosByteLexer(bytes, entry.offset, undefined, undefined, undefined, memory?.retain.bind(memory));
  const object = lex.nextToken(), generation = lex.nextToken(), keyword = lex.nextToken();
  if (object?.kind !== "number" || !object.isInteger || object.value !== objectNumber ||
      generation?.kind !== "number" || !generation.isInteger || generation.value !== generationNumber ||
      keyword?.kind !== "keyword" || keyword.value !== "obj") return undefined;
  const tok = lex.nextToken(), end = lex.nextToken();
  if (tok?.kind === "number" && tok.isInteger && tok.value >= 0 &&
      end?.kind === "keyword" && end.value === "endobj") {
    return tok.value;
  }
  return undefined;
}

function findEndstream(bytes: Uint8Array, fromIndex: number, memory?: PdfMemoryArena, streamRecovery?: ParseCosOptions["streamRecovery"]): number {
  let searchPos = fromIndex;
  let firstMatch = -1;
  while (searchPos <= bytes.length - ENDSTREAM_BYTES.length) {
    const idx = findSubsequence(bytes, ENDSTREAM_BYTES, searchPos);
    if (idx < 0) break;
    if (streamRecovery === "qpdf") {
      const after = bytes[idx + ENDSTREAM_BYTES.length];
      if (after === undefined || isPdfWhitespace(after) || isPdfDelimiter(after)) return idx;
      searchPos = idx + ENDSTREAM_BYTES.length;
      continue;
    }
    if (firstMatch < 0) firstMatch = idx;
    const lex = new CosByteLexer(bytes, idx + ENDSTREAM_BYTES.length, undefined, undefined, undefined, memory?.retain.bind(memory));
    const nextTok = lex.nextToken();
    if (nextTok?.kind === "keyword" && nextTok.value === "endobj") {
      return idx;
    }
    searchPos = idx + ENDSTREAM_BYTES.length;
  }
  return firstMatch;
}


function parseDictionaryStream(dictNode: PdfCosDict, lexer: CosByteLexer, bytes: Uint8Array, onWarning?: ParseCosOptions["onWarning"], xref?: ReadonlyMap<number, PdfXRefEntry>, streamRecovery?: ParseCosOptions["streamRecovery"], memory?: PdfMemoryArena): PdfCosNode {
  const savedAfterDict = lexer.offset;
  const maybeStreamTok = lexer.nextToken();
  if (maybeStreamTok?.kind === "keyword" && maybeStreamTok.value === "stream") {
    let streamStart = lexer.offset;
    let lineEnd = streamStart;
    // Recover horizontal padding only before the delimiter, never in the payload.
    while (bytes[lineEnd] === 32 || bytes[lineEnd] === 9) lineEnd++;
    if (bytes[lineEnd] === 13 || bytes[lineEnd] === 10) {
      if (lineEnd !== streamStart) onWarning?.(`Recovered stream whitespace at byte offset ${streamStart}`);
      streamStart = lineEnd + (bytes[lineEnd] === 13 && bytes[lineEnd + 1] === 10 ? 2 : 1);
    }

    const lengthEntry = dictGet(dictNode, "Length");
    const resolvedLength =
      lengthEntry?.kind === "number"
        ? lengthEntry.value
        : lengthEntry?.kind === "ref"
          ? resolveIndirectIntegerFromBytes(bytes, lengthEntry.objectNumber, lengthEntry.generationNumber, xref, memory)
          : undefined;
    let rawStreamBytes: Uint8Array | undefined;
    let streamEnd = streamStart;
    let endobj: number | undefined;
    if (resolvedLength !== undefined && resolvedLength >= 0 && streamStart + resolvedLength <= bytes.length) {
      const candidateEnd = streamStart + resolvedLength;
      const tailLexer = new CosByteLexer(bytes, candidateEnd, undefined, undefined, undefined, memory?.retain.bind(memory));
      let endToken: CosToken | undefined;
      try {
        endToken = tailLexer.nextToken();
      } catch (error) {
        // Like PDF.js makeStream/tryShift, recover when Length lands inside
        // binary data or an incomplete token instead of accepting truncation.
        if (!(error instanceof PdfError) || error.code !== "E_PARSE") throw error;
      }
      if (endToken?.kind === "keyword" && endToken.value === "endstream") {
        rawStreamBytes = bytes.subarray(streamStart, candidateEnd);
        streamEnd = tailLexer.offset;
      } else if (endToken?.kind === "keyword" && endToken.value === "endobj") {
        // Bound recovery at the declared boundary, before any later object.
        endobj = endToken.span.start;
      }
    }
    if (!rawStreamBytes) {
      onWarning?.(`Recovered stream length at byte offset ${streamStart}`);
      const search = endobj === undefined ? bytes : bytes.subarray(0, endobj + "endobj".length);
      const marker = findEndstream(search, streamStart, memory, streamRecovery);
      if (marker < 0 && endobj === undefined) {
        throw new PdfError("E_PARSE", "Missing endstream keyword in PDF stream object");
      }
      let dataEnd = marker < 0 ? endobj! : marker;
      if (marker >= 0 && bytes[dataEnd - 2] === 0x0d && bytes[dataEnd - 1] === 0x0a) {
        dataEnd -= 2;
      } else if (marker >= 0 && (bytes[dataEnd - 1] === 0x0a || bytes[dataEnd - 1] === 0x0d)) {
        dataEnd -= 1;
      }
      rawStreamBytes = bytes.subarray(streamStart, Math.max(streamStart, dataEnd));
      streamEnd = marker < 0 ? endobj! : marker + ENDSTREAM_BYTES.length;
    }
    lexer.offset = streamEnd;
    return {
      kind: "stream",
      dict: dictNode,
      rawBytes: rawStreamBytes,
      span: { start: dictNode.span!.start, end: streamEnd },
    };
  }
  lexer.offset = savedAfterDict;
  return dictNode;
}

const ENDSTREAM_BYTES = new TextEncoder().encode("endstream");
const STARTXREF_BYTES = new TextEncoder().encode("startxref");

function findSubsequence(haystack: Uint8Array, needle: Uint8Array, fromIndex = 0): number {
  outer: for (let i = fromIndex; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function findLastSubsequence(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = haystack.length - needle.length; i >= 0; i--) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function parseHeader(bytes: Uint8Array): { version: string; offset: number } {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  const idx = head.indexOf("%PDF-");
  if (idx < 0) {
    throw new PdfError("E_PARSE", "Invalid PDF header: missing %PDF- signature");
  }
  return { version: head.slice(idx + 5, idx + 8), offset: idx };
}

function* parseObjectAtOffsetSteps(bytes: Uint8Array, offset: number, maxRecursionDepth: number, repair = false, onWarning?: ParseCosOptions["onWarning"], xref?: ReadonlyMap<number, PdfXRefEntry>, streamRecovery?: ParseCosOptions["streamRecovery"], memory?: PdfMemoryArena): Generator<void, PdfIndirectObject, void> {
  yield;

  const lexer = new CosByteLexer(bytes, offset, undefined, undefined, undefined, memory?.retain.bind(memory));
  const objNumTok = lexer.nextToken();
  const genNumTok = lexer.nextToken();
  const objKwTok = lexer.nextToken();
  if (
    objNumTok?.kind !== "number" ||
    genNumTok?.kind !== "number" ||
    objKwTok?.kind !== "keyword" ||
    objKwTok.value !== "obj"
  ) {
    throw new PdfError("E_PARSE", `Malformed indirect object header at byte offset ${offset}`);
  }
  const value = (yield* parseNodeFromLexerSteps(lexer, bytes, maxRecursionDepth, repair, onWarning, xref, streamRecovery, memory));
  if (!value) {
    throw new PdfError("E_PARSE", `Empty indirect object ${objNumTok.value} at offset ${offset}`);
  }
  return {
    objectNumber: objNumTok.value,
    generationNumber: genNumTok.value,
    value,
    span: { start: objNumTok.span.start, end: lexer.offset },
  };
}

function* parseXrefRevisionAtSteps(bytes: Uint8Array, xrefOffset: number, maxDecompressedBytes: number, maxRecursionDepth: number, maxObjects: number, onWarning?: ParseCosOptions["onWarning"], xrefMode?: ParseCosOptions["xrefMode"], headerOffset = 0, previousRevision = false, streamRecovery?: ParseCosOptions["streamRecovery"], memory?: PdfMemoryArena): Generator<void, PdfRevision, void> {
  yield;
  let work = 0;

  if (!Number.isSafeInteger(xrefOffset) || xrefOffset < headerOffset || xrefOffset >= bytes.length) {
    throw new PdfError("E_PARSE", `Invalid xref offset: ${xrefOffset}`);
  }
  const lexer = new CosByteLexer(bytes, xrefOffset, undefined, undefined, undefined, memory?.retain.bind(memory));
  const firstTok = lexer.nextToken();
  if (!firstTok) {
    throw new PdfError("E_PARSE", `Empty xref at offset ${xrefOffset}`);
  }

  if (firstTok.kind === "keyword" && firstTok.value === "xref") {
    lexer.readXrefLineEnd();
    const entries = new Map<number, PdfXRefEntry>();
    while (true) {
      if (++work % 16 === 0) yield;

      const saved = lexer.offset;
      const tok = lexer.nextToken();
      if (!tok) {
        throw new PdfError("E_PARSE", "Unexpected EOF in xref table");
      }
      if (tok.kind === "keyword" && tok.value === "trailer") {
        break;
      }
      if (tok.kind !== "number") {
        lexer.offset = saved;
        break;
      }
      const startObj = tok.value;
      const countTok = lexer.nextToken();
      if (countTok?.kind !== "number") {
        throw new PdfError("E_PARSE", "Malformed xref subsection header");
      }
      lexer.readXrefLineEnd();
      const count = countTok.value;
      if (!Number.isSafeInteger(startObj) || startObj < 0 || !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(startObj + count)) {
        throw new PdfError("E_PARSE", "Invalid XRef range fields");
      }
      if (count > maxObjects + 1) throw new PdfError("E_LIMIT", "PDF object count limit exceeded while reading xref entries");
      for (let i = 0; i < count; i++) {
      if (++work % 16 === 0) yield;

        const offTok = lexer.nextToken();
        const genTok = lexer.nextToken();
        const flagTok = lexer.nextToken();
        if (offTok?.kind !== "number" || genTok?.kind !== "number" || flagTok?.kind !== "keyword") {
          throw new PdfError("E_PARSE", "Malformed xref entry row");
        }
        lexer.readXrefLineEnd();
        const objNum = startObj + i;
        if (flagTok.value === "n") {
          if (!Number.isSafeInteger(offTok.value) || offTok.value < 0) throw new PdfError("E_PARSE", "Invalid uncompressed XRef offset");
          entries.set(objNum, {
            type: "uncompressed",
            objectNumber: objNum,
            offset: offTok.value + headerOffset,
            generationNumber: genTok.value,
          });
        } else {
          entries.set(objNum, {
            type: "free",
            objectNumber: objNum,
            nextFreeObjectNumber: offTok.value,
            generationNumber: genTok.value,
          });
        }
        if (entries.size > maxObjects + 1) throw new PdfError("E_LIMIT", "PDF object count limit exceeded while reading xref entries");
      }
    }
    const trailerNode = (yield* parseNodeFromLexerSteps(lexer, bytes, maxRecursionDepth, undefined, undefined, undefined, undefined, memory));
    if (!trailerNode || trailerNode.kind !== "dict") {
      throw new PdfError("E_PARSE", "Missing trailer dictionary after xref table");
    }
    const prevNode = dictGet(trailerNode, "Prev");
    return {
      xrefOffset,
      trailer: trailerNode,
      entries,
      previousXrefOffset: prevNode?.kind === "number" ? prevNode.value + headerOffset : undefined,
    };
  }

  // Cross-reference stream (PDF 1.5+)
  const xrefObj = (yield* parseObjectAtOffsetSteps(bytes, xrefOffset, maxRecursionDepth, false, onWarning, undefined, streamRecovery, memory));
  if (xrefObj.value.kind !== "stream") {
    throw new PdfError("E_PARSE", `Expected xref table or XRef stream at offset ${xrefOffset}`);
  }
  const dict = xrefObj.value.dict;
  const wArray = dictGet(dict, "W");
  const sizeNode = dictGet(dict, "Size");
  // PDF.js readXRefStream requires nonnegative integral field widths and at
  // least one byte per entry, preventing a zero-width allocation loop.
  if (wArray?.kind !== "array" || wArray.items.length !== 3 || !wArray.items.every(node => node.kind === "number" && Number.isSafeInteger(node.value) && node.value >= 0)) {
    throw new PdfError("E_PARSE", "Invalid XRef entry fields length");
  }
  const [w0, w1, w2] = wArray.items.map(node => node.kind === "number" ? node.value : 0) as [number, number, number];
  const stride = w0 + w1 + w2;
  if (!Number.isSafeInteger(stride) || stride === 0) throw new PdfError("E_PARSE", "Invalid XRef entry fields length");
  if (sizeNode?.kind !== "number" || !Number.isSafeInteger(sizeNode.value) || sizeNode.value < 0) {
    throw new PdfError("E_PARSE", "Invalid XRef stream Size");
  }

  const indexArray = dictGet(dict, "Index");
  const subsections: Array<[number, number]> = [];
  if (indexArray) {
    if (indexArray.kind !== "array" || indexArray.items.length % 2 !== 0) throw new PdfError("E_PARSE", "Invalid XRef range fields");
    for (let i = 0; i < indexArray.items.length; i += 2) {
      if (++work % 16 === 0) yield;

      const first = indexArray.items[i];
      const count = indexArray.items[i + 1];
      if (first?.kind !== "number" || count?.kind !== "number" || !Number.isSafeInteger(first.value) || first.value < 0 || !Number.isSafeInteger(count.value) || count.value < 0 || !Number.isSafeInteger(first.value + count.value)) {
        throw new PdfError("E_PARSE", "Invalid XRef range fields");
      }
      subsections.push([first.value, count.value]);
    }
  } else {
    subsections.push([0, sizeNode.value]);
  }

  const decoded = decodeStreamObject(xrefObj.value, maxDecompressedBytes, undefined, false, memory);
  const entries = new Map<number, PdfXRefEntry>();
  let pos = 0;

  const readInt = (len: number): number => {
    let v = 0;
    for (let i = 0; i < len; i++) {
      v = v * 256 + (decoded[pos++] ?? 0);
    }
    if (!Number.isSafeInteger(v)) throw new PdfError("E_PARSE", "Invalid XRef field value");
    return v;
  };

  for (const [startObj, count] of subsections) {
      if (++work % 16 === 0) yield;

    if (count > (decoded.length - pos) / stride) throw new PdfError("E_PARSE", "Truncated XRef stream");
    if (count > maxObjects + 1) throw new PdfError("E_LIMIT", "PDF object count limit exceeded while reading xref entries");
    for (let i = 0; i < count; i++) {
      if (++work % 16 === 0) yield;

      const objNum = startObj + i;
      const field0 = w0 > 0 ? readInt(w0) : 1;
      const field1 = readInt(w1);
      const field2 = w2 > 0 ? readInt(w2) : 0;
      if (field0 === 0) {
        entries.set(objNum, {
          type: "free",
          objectNumber: objNum,
          nextFreeObjectNumber: field1,
          generationNumber: field2,
        });
      } else if (field0 === 1) {
        entries.set(objNum, {
          type: "uncompressed",
          objectNumber: objNum,
          offset: field1 + headerOffset,
          generationNumber: field2,
        });
      } else if (field0 === 2) {
        entries.set(objNum, {
          type: "compressed",
          objectNumber: objNum,
          objectStreamNumber: field1,
          indexInStream: field2,
        });
      } else if (xrefMode === "qpdf") {
        entries.set(objNum, { type: "free", objectNumber: objNum, generationNumber: 0 });
      } else {
        throw new PdfError("E_PARSE", `Invalid XRef entry type: ${field0}`);
      }
      if (entries.size > maxObjects + 1) throw new PdfError("E_LIMIT", "PDF object count limit exceeded while reading xref entries");
    }
  }

  if (!previousRevision && !entries.has(xrefObj.objectNumber)) {
    onWarning?.("xref entry for the xref stream itself is missing - a common error handled correctly by qpdf and most other applications");
    entries.set(xrefObj.objectNumber, { type: "uncompressed", objectNumber: xrefObj.objectNumber, generationNumber: xrefObj.generationNumber, offset: xrefOffset });
    if (entries.size > maxObjects + 1) throw new PdfError("E_LIMIT", "PDF object count limit exceeded while reading xref entries");
  }
  const prevNode = dictGet(dict, "Prev");
  return {
    xrefOffset,
    trailer: dict,
    entries,
    previousXrefOffset: prevNode?.kind === "number" ? prevNode.value + headerOffset : undefined,
  };
}

function* repairScanCosDocumentSteps(bytes: Uint8Array, maxObjects: number, maxRecursionDepth: number, streamRecovery?: ParseCosOptions["streamRecovery"], memory?: PdfMemoryArena): Generator<void, {
  objects: Map<number, PdfIndirectObject>;
  trailers: PdfCosDict[];
}, void> {
  yield;
  const objects = new Map<number, PdfIndirectObject>();
  const trailers: PdfCosDict[] = [];
  const work = repairCandidateSteps(bytes.length);
  let turns = 0;
  try {
    let step = work.next();
    while (!step.done) {
      if (++turns % 4096 === 0) yield;
      const request = step.value;
      let result: number | undefined;
      if (request.kind === "byte") result = bytes[request.offset];
      else {
        try {
          if (request.kind === "trailer") {
            const lexer = new CosByteLexer(bytes, request.offset, undefined, undefined, undefined, memory?.retain.bind(memory));
            const value = yield* parseNodeFromLexerSteps(lexer, bytes, maxRecursionDepth, true, undefined, undefined, undefined, memory);
            if (value?.kind === "dict") trailers.push(value);
            result = lexer.offset;
          } else {
            const parsed = yield* parseObjectAtOffsetSteps(bytes, request.offset, maxRecursionDepth, true, undefined, undefined, streamRecovery, memory);
            objects.set(parsed.objectNumber, parsed);
            if (parsed.value.kind === "stream") {
              const type = dictGet(parsed.value.dict, "Type");
              if (type?.kind === "name" && type.decoded === "XRef") trailers.push(parsed.value.dict);
            }
            if (objects.size > maxObjects) throw new PdfError("E_LIMIT", "PDF object count limit exceeded");
            result = parsed.span?.end;
          }
        } catch (error) {
          if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
          // Preserve the buffered repair path's damaged-fragment tolerance.
        }
      }
      step = work.next(result);
    }
  } finally { work.return(); }
  return { objects, trailers };
}

function* unpackRecoveredObjectsSteps(objects: Map<number, PdfIndirectObject>, maxObjects: number, maxDecompressedBytes: number, maxRecursionDepth: number, memory?: PdfMemoryArena): Generator<void, void, void> {
  yield;
  let work = 0;

  // Unpack any discovered /Type /ObjStm compressed object streams so Catalog/Info inside ObjStm can be recovered
  for (const obj of [...objects.values()]) {
      if (++work % 16 === 0) yield;

    if (obj.value.kind === "stream") {
      const t = dictGet(obj.value.dict, "Type");
      if (t?.kind === "name" && t.decoded === "ObjStm") {
        try {
          for (const [unpackedNum, unpackedVal] of (yield* unpackObjectStreamSteps(obj.value, maxDecompressedBytes, maxRecursionDepth, true, undefined, memory)).entries()) {
      if (++work % 16 === 0) yield;

            if (!objects.has(unpackedNum)) {
              objects.set(unpackedNum, {
                objectNumber: unpackedNum,
                generationNumber: 0,
                value: unpackedVal,
              });
              if (objects.size > maxObjects) throw new PdfError("E_LIMIT", "PDF object count limit exceeded");
            }
          }
        } catch (error) {
          if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
          // Ignore damaged object stream
        }
      }
    }
  }

}

function recoveredReferences(objects: Map<number, PdfIndirectObject>): { rootRef?: PdfCosRef; infoRef?: PdfCosRef } {
  let rootRef: PdfCosRef | undefined;
  let infoRef: PdfCosRef | undefined;
  for (const obj of objects.values()) {
    const dict = obj.value.kind === "dict" ? obj.value : obj.value.kind === "stream" ? obj.value.dict : undefined;
    if (!dict) continue;
    const typeEntry = dictGet(dict, "Type");
    if (typeEntry?.kind === "name" && typeEntry.decoded === "Catalog") {
      rootRef = { kind: "ref", objectNumber: obj.objectNumber, generationNumber: obj.generationNumber };
    } else if (!rootRef && typeEntry?.kind === "name" && typeEntry.decoded === "XRef") {
      const xrefRoot = dictGet(dict, "Root");
      if (xrefRoot?.kind === "ref") rootRef = xrefRoot;
    }
    if (dictGet(dict, "Title") || dictGet(dict, "Producer") || dictGet(dict, "Author")) {
      infoRef = { kind: "ref", objectNumber: obj.objectNumber, generationNumber: obj.generationNumber };
    }
  }

  return { ...(rootRef ? { rootRef } : {}), ...(infoRef ? { infoRef } : {}) };
}

function* unpackObjectStreamSteps(
  streamObj: PdfCosStream,
  maxDecompressedBytes: number,
  maxRecursionDepth: number,
  repair = false,
  onWarning?: ParseCosOptions["onWarning"], memory?: PdfMemoryArena
): Generator<void, Map<number, PdfCosNode>, void> {
  yield;
  let work = 0;

  const nNode = dictGet(streamObj.dict, "N");
  const firstNode = dictGet(streamObj.dict, "First");
  if (nNode?.kind !== "number" || firstNode?.kind !== "number") {
    throw new PdfError("E_PARSE", "Invalid /ObjStm dictionary: missing /N or /First");
  }
  const decoded = decodeStreamObject(streamObj, maxDecompressedBytes, undefined, false, memory);
  const headerLexer = new CosByteLexer(decoded, 0, undefined, undefined, undefined, memory?.retain.bind(memory));
  const pairs: Array<{ objectNumber: number; relativeOffset: number }> = [];
  for (let i = 0; i < nNode.value; i++) {
      if (++work % 16 === 0) yield;

    const numTok = headerLexer.nextToken();
    const offTok = headerLexer.nextToken();
    if (numTok?.kind === "number" && offTok?.kind === "number") {
      pairs.push({ objectNumber: numTok.value, relativeOffset: offTok.value });
    }
  }
  const result = new Map<number, PdfCosNode>();
  for (const pair of pairs) {
      if (++work % 16 === 0) yield;

    try {
      const valLexer = new CosByteLexer(decoded, firstNode.value + pair.relativeOffset, undefined, undefined, undefined, memory?.retain.bind(memory));
      const node = (yield* parseNodeFromLexerSteps(valLexer, decoded, maxRecursionDepth, repair, onWarning, undefined, undefined, memory));
      if (node) {
        result.set(pair.objectNumber, node);
      }
    } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      // Skip malformed entry in object stream
    }
  }
  return result;
}

export function* parseCosDocumentSteps(bytes: Uint8Array, options: ParseCosOptions = {}): Generator<void, ParsedCosDocument, void> {
  yield;
  const memory = options.memoryBudget ? new PdfMemoryArena(options.memoryBudget) : undefined;
  memory?.retain(bytes.buffer.byteLength);
  let work = 0;

  const { version, offset: headerOffset } = parseHeader(bytes);
  const recovery = options.recovery ?? "strict";
  const maxObjects = options.maxObjects ?? Infinity;
  const maxDecompressedBytes = options.maxDecompressedBytes ?? Infinity;
  const maxRecursionDepth = options.maxRecursionDepth ?? Infinity;

  const startXrefIdx = findLastSubsequence(bytes, STARTXREF_BYTES);
  const revisions: PdfRevision[] = [];
  let repairedTrailer: PdfCosDict | undefined;
  const mergedXref = new Map<number, PdfXRefEntry>();
  let rootRef: PdfCosRef | undefined;
  let infoRef: PdfCosRef | undefined;
  let directInfo: PdfCosDict | undefined;
  let encryptRef: PdfCosRef | undefined;
  let encryptNode: PdfCosRef | PdfCosDict | undefined;
  let idArray: PdfCosArray | undefined;

  let useRepair = false;
  if (startXrefIdx < 0) {
    if (recovery === "repair") {
      useRepair = true;
    } else {
      throw new PdfError("E_PARSE", "Invalid PDF trailer: missing startxref");
    }
  } else {
    const startLexer = new CosByteLexer(bytes, startXrefIdx + STARTXREF_BYTES.length, undefined, undefined, undefined, memory?.retain.bind(memory));
    const offsetTok = startLexer.nextToken();
    if (offsetTok?.kind !== "number") {
      if (recovery === "repair") {
        useRepair = true;
      } else {
        throw new PdfError("E_PARSE", "Invalid startxref byte offset");
      }
    } else {
      try {
        let currentXrefOffset: number | undefined = offsetTok.value + headerOffset;
        const visitedOffsets = new Set<number>();
        while (currentXrefOffset !== undefined) {
          if (visitedOffsets.has(currentXrefOffset)) throw new PdfError("E_PARSE", "loop detected following xref tables");
      if (++work % 16 === 0) yield;

          visitedOffsets.add(currentXrefOffset);
          const rev: PdfRevision = (yield* parseXrefRevisionAtSteps(bytes, currentXrefOffset, maxDecompressedBytes, maxRecursionDepth, maxObjects, options.onWarning, options.xrefMode, headerOffset, revisions.length > 0, options.streamRecovery, memory));
          revisions.push(rev);
          for (const [num, entry] of rev.entries.entries()) {
      if (++work % 16 === 0) yield;

            if (!mergedXref.has(num)) {
              mergedXref.set(num, entry);
              if (mergedXref.size > maxObjects + 1) throw new PdfError("E_LIMIT", "PDF object count limit exceeded while reading xref entries");
            }
          }
          const r = dictGet(rev.trailer, "Root");
          if (!rootRef && r?.kind === "ref") rootRef = r;
          const inf = dictGet(rev.trailer, "Info");
          if (!infoRef && !directInfo) {
            if (inf?.kind === "ref") infoRef = inf;
            else if (inf?.kind === "dict") directInfo = inf;
          }
          const enc = dictGet(rev.trailer, "Encrypt");
          if (!encryptNode && (enc?.kind === "ref" || enc?.kind === "dict")) {
            encryptNode = enc;
            if (enc.kind === "ref") encryptRef = enc;
          }
          const id = dictGet(rev.trailer, "ID");
          if (!idArray && id?.kind === "array") idArray = id;

          currentXrefOffset = rev.previousXrefOffset;
        }
      } catch (err) {
        if (err instanceof PdfError && err.code === "E_LIMIT") throw err;
        if (recovery === "repair") {
          if (err instanceof PdfError && err.message === "loop detected following xref tables") options.onWarning?.(err.message);
          useRepair = true;
        } else {
          throw err;
        }
      }
    }
  }

  if (options.xrefMode === "qpdf" && !useRepair && rootRef) {
    const rootEntry = mergedXref.get(rootRef.objectNumber);
    if (!rootEntry || rootEntry.type === "free") throw new PdfError("E_PARSE", "unable to find /Root dictionary");
  }

  const declaredSize = revisions[0] && dictGet(revisions[0].trailer, "Size");
  let highestObject = 0;
  for (const number of mergedXref.keys()) highestObject = Math.max(highestObject, number);
  if (!useRepair && declaredSize?.kind === "number" && declaredSize.value !== highestObject + 1) options.onWarning?.(`reported number of objects (${declaredSize.value}) is not one plus the highest object number (${highestObject})`);

  let objects = new Map<number, PdfIndirectObject>();
  if (!useRepair && rootRef) {
    try {
      for (const [objNum, entry] of mergedXref.entries()) {
      if (++work % 16 === 0) yield;

        if (entry.type !== "uncompressed") continue;
        const parsed = (yield* parseObjectAtOffsetSteps(bytes, entry.offset ?? 0, maxRecursionDepth, recovery === "repair", options.onWarning, mergedXref, options.streamRecovery, memory));
        // PDF.js fetchUncompressed validates both identifiers before using the
        // object. Bad offsets can otherwise silently substitute another object.
        if (parsed.objectNumber !== objNum || parsed.generationNumber !== (entry.generationNumber ?? 0)) {
          throw new PdfError("E_PARSE", `Bad uncompressed XRef entry for object ${objNum}`);
        }
        objects.set(objNum, parsed);
        if (objects.size > maxObjects) throw new PdfError("E_LIMIT", "PDF object count limit exceeded");
      }
    } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      if (recovery !== "repair") throw error;
      useRepair = true;
    }
  }
  if (useRepair || !rootRef) {
    if (recovery !== "repair") {
      throw new PdfError("E_PARSE", "PDF trailer missing /Root reference");
    }
    useRepair = true;
    options.onWarning?.("Damaged cross-reference data; reconstructing cross-reference table");
    const scanned = (yield* repairScanCosDocumentSteps(bytes, maxObjects, maxRecursionDepth, options.streamRecovery, memory));
    objects = scanned.objects;
    revisions.length = 0;
    mergedXref.clear();
    // Prefer a trailer carrying encryption and ID, as PDF.js does. Search the
    // latest revision first to match the latest object bodies retained above.
    const hasObjectStreams = [...objects.values()].some(obj => {
      const type = obj.value.kind === "stream" && dictGet(obj.value.dict, "Type");
      return type && type.kind === "name" && type.decoded === "ObjStm";
    });
    const candidates = scanned.trailers.filter(dict => {
      const root = dictGet(dict, "Root");
      if (root?.kind !== "ref") return false;
      if (options.xrefMode === "qpdf") return true;
      const catalog = objects.get(root.objectNumber)?.value;
      // Compressed roots can only be validated after authentication/unpacking.
      if (!catalog) return hasObjectStreams;
      if (catalog.kind !== "dict") return false;
      const pages = dictGet(catalog, "Pages");
      if (pages?.kind === "dict") return true;
      if (pages?.kind !== "ref") return false;
      const pageTree = objects.get(pages.objectNumber)?.value;
      return pageTree ? pageTree.kind === "dict" : hasObjectStreams;
    }).reverse();
    const encrypted = candidates.filter(dict => {
      const value = dictGet(dict, "Encrypt");
      return value?.kind === "dict" || value?.kind === "ref";
    });
    const preferred = encrypted.length ? encrypted : candidates;
    const trailer = preferred.find(dict => dictGet(dict, "ID")?.kind === "array") ?? preferred[0];
    repairedTrailer = trailer;
    const root = trailer && dictGet(trailer, "Root");
    const info = trailer && dictGet(trailer, "Info");
    const encrypt = trailer && dictGet(trailer, "Encrypt");
    const id = trailer && dictGet(trailer, "ID");
    rootRef = root?.kind === "ref" ? root : undefined;
    infoRef = info?.kind === "ref" ? info : undefined;
    directInfo = info?.kind === "dict" ? info : undefined;
    encryptNode = encrypt?.kind === "ref" || encrypt?.kind === "dict" ? encrypt : undefined;
    encryptRef = encrypt?.kind === "ref" ? encrypt : undefined;
    idArray = id?.kind === "array" ? id : undefined;
    // Without any trailer, an unencrypted catalog may itself be compressed.
    if (!rootRef && !encryptNode) (yield* unpackRecoveredObjectsSteps(objects, maxObjects, maxDecompressedBytes, maxRecursionDepth, memory));
    const fallback = recoveredReferences(objects);
    rootRef ??= fallback.rootRef;
    infoRef ??= fallback.infoRef;
    if (!rootRef) throw new PdfError("E_PARSE", "Unable to repair PDF: no /Type /Catalog object found");
    repairedTrailer ??= { kind: "dict", entries: [] };
    dictSet(repairedTrailer, "Root", rootRef);
  }

  const doc = new ParsedCosDocument({
    memory,
    version,
    bytes,
    objects,
    revisions,
    rootRef,
    infoRef,
    encryptRef,
    idArray,
    maxDecompressedBytes,
    maxRecursionDepth,
  });

  doc.trailer ??= repairedTrailer;

  if (encryptNode) {
    const encryptDict = doc.resolveDict(encryptNode);
    if (!encryptDict) {
      throw new PdfError("E_PARSE", "Missing /Encrypt dictionary object");
    }
    let idFirstBytes = new Uint8Array(16);
    if (idArray && idArray.items.length > 0) {
      const firstId = idArray.items[0];
      if (firstId?.kind === "string") {
        idFirstBytes = new Uint8Array(firstId.bytes);
      }
    }
    const encState = authenticateStandardEncryption(encryptDict, idFirstBytes, options.password ?? "", {
      resolve: node => node.kind === "ref" ? doc.getObject(node.objectNumber) : node,
      maxRecursionDepth,
      encryptionKey: options.encryptionKey,
    });
    doc.encryption = encState;
    yield* decryptCosDocumentSteps(doc, encState);
  }

  if (useRepair) {
    (yield* unpackRecoveredObjectsSteps(objects, maxObjects, maxDecompressedBytes, maxRecursionDepth, memory));
    const fallback = recoveredReferences(objects);
    if (options.xrefMode === "qpdf" && !doc.getObject(doc.rootRef.objectNumber) && fallback.rootRef) {
      doc.rootRef = fallback.rootRef;
      if (doc.trailer) dictSet(doc.trailer, "Root", doc.rootRef);
    }
    doc.infoRef ??= fallback.infoRef;
  }

  // Unpack compressed objects from /ObjStm streams after decryption
  const objStmCache = new Map<number, Map<number, PdfCosNode>>();
  for (const [objNum, entry] of mergedXref.entries()) {
      if (++work % 16 === 0) yield;

    if (entry.type === "compressed" && entry.objectStreamNumber !== undefined) {
      let unpacked = objStmCache.get(entry.objectStreamNumber);
      if (!unpacked) {
        const stmObj = objects.get(entry.objectStreamNumber)?.value;
        if (stmObj?.kind === "stream") {
          unpacked = (yield* unpackObjectStreamSteps(stmObj, maxDecompressedBytes, maxRecursionDepth, recovery === "repair", options.onWarning, memory));
          objStmCache.set(entry.objectStreamNumber, unpacked);
        }
      }
      const val = unpacked?.get(objNum);
      if (val) {
        objects.set(objNum, {
          objectNumber: objNum,
          generationNumber: 0,
          value: val,
        });
        if (objects.size > maxObjects) throw new PdfError("E_LIMIT", "PDF object count limit exceeded");
      }
    }
  }

  // Legacy writers may embed Info directly in a trailer. Normalize only after
  // decryption and object-stream expansion, keeping every custom value intact.
  if (directInfo) {
    if (objects.size >= maxObjects) throw new PdfError("E_LIMIT", "PDF object count limit exceeded");
    doc.infoRef = doc.allocateObject(directInfo);
  }

  return doc;
}
export function parseCosDocument(bytes: Uint8Array, options: ParseCosOptions = {}): ParsedCosDocument { return drainWork(parseCosDocumentSteps(bytes, options)); }
