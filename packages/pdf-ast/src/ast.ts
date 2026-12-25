import { PDF_DOC_ENCODING_REVERSE, PdfStringDecoder } from "./pdf-string-decoder.js";
export { cosNull, cosBool, formatPdfNumber, cosNumber, cosArray, cosRef } from "./cos/values.js";
import { cosNumber } from "./cos/values.js";
import type { PdfMemoryArena } from "./memory-budget.js";
import { encodeFlate } from "./cos/filters.js";

export interface ByteSpan {
  readonly start: number;
  readonly end: number;
}

export type PdfRect = readonly [number, number, number, number];

// ============================================================================
// Layer 1: COS & Revision Object Graph AST
// ============================================================================

export interface PdfCosNull {
  readonly kind: "null";
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosBoolean {
  readonly kind: "boolean";
  readonly value: boolean;
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosNumber {
  readonly kind: "number";
  readonly value: number;
  readonly raw: string;
  readonly isInteger: boolean;
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosName {
  readonly kind: "name";
  readonly decoded: string;
  /** Name bytes after #xx unescaping, without the leading slash. */
  readonly rawBytes: Uint8Array;
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosString {
  /** Implicit resource-value backing, expanded only when the resource is selected. */
  readonly deferred?: boolean;
  /** Retained content payload. When present, bytes is empty and the caller owns backing lifetime. */
  readonly storedBytes?: PdfStoredBytes;
  readonly kind: "string";
  readonly format?: "literal" | "hex" | undefined;
  readonly encoding?: "literal" | "hex" | undefined;
  readonly bytes: Uint8Array;
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosArray {
  /** Implicit resource-value backing, expanded only when the resource is selected. */
  readonly deferred?: boolean;
  /** Retained elements; items is empty when this descriptor is present. */
  readonly storedItems?: PdfStoredItems;
  readonly kind: "array";
  readonly items: PdfCosNode[];
  readonly span?: ByteSpan | undefined;
}

export interface PdfDictEntry {
  readonly key: PdfCosName;
  readonly value: PdfCosNode;
}

export interface PdfCosDict {
  /** Implicit resource-value backing, expanded only when the resource is selected. */
  readonly deferred?: boolean;
  /** Caller-backed ordered entries; entries is empty when this descriptor is present. */
  readonly storedEntries?: PdfStoredItems;
  readonly kind: "dict";
  readonly entries: PdfDictEntry[];
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosStream {
  readonly kind: "stream";
  readonly dict: PdfCosDict;
  readonly rawBytes: Uint8Array;
  readonly decodedBytes?: Uint8Array | undefined;
  readonly span?: ByteSpan | undefined;
}

export interface PdfCosRef {
  readonly kind: "ref";
  readonly objectNumber: number;
  readonly generationNumber: number;
  readonly span?: ByteSpan | undefined;
}

export type PdfCosNode =
  | PdfCosNull
  | PdfCosBoolean
  | PdfCosNumber
  | PdfCosName
  | PdfCosString
  | PdfCosArray
  | PdfCosDict
  | PdfCosStream
  | PdfCosRef;

export interface PdfIndirectObject {
  readonly objectNumber: number;
  readonly generationNumber: number;
  readonly value: PdfCosNode;
  readonly span?: ByteSpan | undefined;
}

export interface PdfXRefEntry {
  readonly objectNumber: number;
  readonly generationNumber?: number | undefined;
  readonly type: "free" | "uncompressed" | "compressed";
  readonly offset?: number | undefined;
  readonly nextFreeObjectNumber?: number | undefined;
  readonly objectStreamNumber?: number | undefined;
  readonly indexInStream?: number | undefined;
  readonly indexInObjectStream?: number | undefined;
}

export interface PdfRevision {
  readonly xrefOffset: number;
  readonly entries: ReadonlyMap<number, PdfXRefEntry>;
  readonly trailer: PdfCosDict;
  readonly previousXrefOffset?: number | undefined;
}

export interface PdfPermissions {
  readonly print: boolean;
  readonly modify: boolean;
  readonly copy: boolean;
  readonly addNotes: boolean;
  readonly fillForms: boolean;
  readonly extractAccessibility: boolean;
  readonly assemble: boolean;
  readonly printHighRes: boolean;
}

export interface PdfEncryptionState {
  readonly filter: string;
  readonly version: number;
  readonly revision: number;
  readonly keyLengthBits: number;
  readonly encryptMetadata: boolean;
  readonly permissions: PdfPermissions;
  readonly fileKey: Uint8Array;
}

// ============================================================================
// Layer 2: Content Stream & Display List AST
// ============================================================================

export type PdfTextCommand =
  | { readonly kind: "font"; readonly fontName: string; readonly size: number }
  | { readonly kind: "matrix"; readonly matrix: readonly [number, number, number, number, number, number] }
  | { readonly kind: "move"; readonly tx: number; readonly ty: number; readonly setLeading?: boolean | undefined }
  | { readonly kind: "next-line" }
  | { readonly kind: "leading"; readonly leading: number }
  | { readonly kind: "char-spacing"; readonly charSpace: number }
  | { readonly kind: "word-spacing"; readonly wordSpace: number }
  | { readonly kind: "horiz-scaling"; readonly scalePercent: number }
  | { readonly kind: "render-mode"; readonly mode: number }
  | { readonly kind: "rise"; readonly rise: number }
  | { readonly kind: "show-text"; readonly token: PdfCosString }
  | { readonly kind: "show-text-array"; readonly storedItems?: PdfStoredItems; readonly items: readonly (PdfCosString | PdfCosNumber)[] }
  | { readonly kind: "state-op"; readonly operator: string; readonly operands: readonly PdfCosNode[] };

export type PdfPathSegment =
  | { readonly kind: "move"; readonly x: number; readonly y: number }
  | { readonly kind: "line"; readonly x: number; readonly y: number }
  | { readonly kind: "cubic"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly x: number; readonly y: number }
  | { readonly kind: "rect"; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly kind: "close" };

/** Caller-owned linked path blocks. The backing remains live while consumers replay it. */
export interface PdfStoredPath {
  readonly kind: "stored-path";
  /** Placement applied during replay; count still describes the backing records. */
  readonly matrix?: readonly [number, number, number, number, number, number];
  readonly storage: PdfPixelStorage;
  readonly position: number;
  readonly count: number;
  readonly bounds: readonly [number, number, number, number];
}

/** Persistent clip vector in caller storage. Height is bounded by safe integer addresses. */
export interface PdfStoredClipPaths {
  readonly kind: "stored-clips";
  readonly storage: PdfPixelStorage;
  readonly position: number;
  readonly count: number;
  readonly height: number;
}

/** A clipping intersection. Bare segment arrays retain nonzero semantics. */
export type PdfClipPath = readonly PdfPathSegment[] | {
  readonly segments: readonly PdfPathSegment[];
  readonly storedSegments?: PdfStoredPath | undefined;
  readonly fillRule: "nonzero" | "evenodd";
};

export type PdfContentNode =
  | { readonly kind: "graphics-group"; readonly resources?: PdfCosDict; readonly ops: PdfContentNode[] }
  | {
      readonly kind: "marked-content";
      /** Identity shared by fragments of one parsed marked-content sequence. */
      readonly scope?: object;
      readonly tag: string;
      readonly properties?: PdfCosDict | string | undefined;
      readonly actualText?: string | undefined;
  readonly storedActualText?: PdfStoredBytes | undefined;
      readonly mcid?: number | undefined;
      readonly children: PdfContentNode[];
    }
  | { readonly kind: "text-object"; readonly commands: PdfTextCommand[]; readonly continuation?: boolean; readonly end?: boolean }
  | {
      readonly kind: "path-op";
      readonly segments: PdfPathSegment[];
      readonly storedSegments?: PdfStoredPath | undefined;
      readonly paint: "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n";
      readonly clip?: "W" | "W*" | undefined;
    }
  | { readonly kind: "xobject"; readonly name: string }
  | { readonly kind: "inline-image"; readonly dict: PdfCosDict; readonly data: Uint8Array }
  | { readonly kind: "state-op"; readonly operator: string; readonly operands: PdfCosNode[] };

export interface PdfRgbColor {
  /** Retained process inks for overprint simulation; absent for ordinary RGB painting. */
  readonly cmyk?: readonly number[];
  readonly overprintMask?: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** Replayable capture records in caller backing, with cached compositing flags. */
export interface PdfStoredOperations {
  readonly kind: "stored-operations";
  readonly storage: PdfPixelStorage;
  readonly position: number;
  readonly count: number;
  readonly effects: number;
}

/** A transparency-group mask evaluated in page coordinates at the gs operator. */
export interface PdfSoftMask {
  /** Identity within one retained page evaluation, preserved across capture records. */
  readonly retainedId?: number;
  readonly subtype: "Alpha" | "Luminosity";
  /** Transformed Form BBox in page coordinates. */
  readonly bounds?: PdfRect | undefined;
  readonly operations: readonly PdfPaintOperation[];
  readonly storedOperations?: PdfStoredOperations | undefined;
  readonly backdrop: PdfRgbColor;
  readonly transferMap?: Uint8Array | undefined;
}

export interface PdfPlacedGlyph {
  /** Text-showing operator identity within an evaluation, including Form invocations. */
  readonly textShow?: number;
  /** CID writing mode: advance down the text Y axis without rotating glyph outlines. */
  readonly vertical?: boolean;
  /** Glyph paint geometry, kept separate from page drawings for extraction. */
  readonly outline?: PdfEvaluatedPath | undefined;
  readonly charCode: number;
  readonly unicode: string;
  readonly bbox: PdfRect;
  readonly baselineY: number;
  readonly advanceWidth: number;
  readonly matrix: readonly [number, number, number, number, number, number];
  readonly fontSize: number;
  /** Type 3 size estimate used only for text extraction, never painting. */
  readonly type3FontSize?: number;
  /** Type 3 size for HTML export, independent of plain-text calibration. */
  readonly type3HtmlFontSize?: number;
  readonly type3AdvanceWidth?: number;
  readonly fontName: string;
  readonly color: PdfRgbColor;
  readonly renderMode?: number | undefined;
  readonly mcid?: number | undefined;
  /** ActualText marked-content occurrence within an evaluation, including Form invocations. */
  readonly actualTextSpan?: number | undefined;
  readonly actualText?: string | undefined;
  readonly storedActualText?: PdfStoredBytes | undefined;
  /** Device RGB transfer tables applied only when painting, never to extracted samples. */
  readonly transferMaps?: readonly Uint8Array[] | undefined;
  readonly blendMode?: string | undefined;
  readonly clipPaths?: readonly PdfClipPath[] | undefined;
  readonly storedClipPaths?: PdfStoredClipPaths | undefined;
  readonly clipImages?: readonly PdfEvaluatedImage[] | undefined;
  readonly softMask?: PdfSoftMask | undefined;
  readonly clipRect?: readonly [number, number, number, number] | undefined;
}

/** Normalized dash distances in caller-owned Float64 backing. */
export interface PdfStoredDash {
  readonly storage: PdfPixelStorage;
  readonly position: number;
  readonly length: number;
  readonly total: number;
}

export interface PdfEvaluatedPath {
  readonly segments: readonly PdfPathSegment[];
  readonly storedSegments?: PdfStoredPath | undefined;
  readonly strokeColor?: PdfRgbColor | undefined;
  readonly strokeAlpha?: number | undefined;
  readonly fillColor?: PdfRgbColor | undefined;
  readonly fillAlpha?: number | undefined;
  readonly strokeWidth: number;
  /** Paint-time user-to-page transform for stroke width/dashes; segments remain in page coordinates. */
  readonly strokeMatrix?: readonly [number, number, number, number, number, number] | undefined;
  readonly lineCap?: 0 | 1 | 2 | undefined;
  readonly lineJoin?: 0 | 1 | 2 | undefined;
  readonly miterLimit?: number | undefined;
  readonly fillRule?: "nonzero" | "evenodd" | undefined;
  readonly dashArray?: readonly number[] | undefined;
  readonly storedDash?: PdfStoredDash | undefined;
  readonly dashPhase?: number | undefined;
  /** Device RGB transfer tables applied only when painting, never to extracted samples. */
  readonly transferMaps?: readonly Uint8Array[] | undefined;
  readonly blendMode?: string | undefined;
  readonly isClip?: boolean | undefined;
  readonly clipPaths?: readonly PdfClipPath[] | undefined;
  readonly storedClipPaths?: PdfStoredClipPaths | undefined;
  readonly clipImages?: readonly PdfEvaluatedImage[] | undefined;
  readonly softMask?: PdfSoftMask | undefined;
  readonly clipRect?: readonly [number, number, number, number] | undefined;
}

/** Caller-owned random-access pixel backing. Range results may be borrowed. */
export interface PdfPixelStorage {
  allocate(length: number): number;
  read(position: number, length: number, options?: {readonly signal?: AbortSignal}): Promise<Uint8Array>;
  write(position: number, bytes: Uint8Array, options?: {readonly signal?: AbortSignal}): Promise<void>;
}
export interface PdfStoredPixels {
  readonly storage: PdfPixelStorage;
  readonly position: number;
  /** Optional two-color RGBA palette (0xRRGGBBAA), with continuous MSB-first packed pixel bits. */
  readonly palette?: readonly [number, number];
}
export interface PdfStoredBytes extends PdfStoredPixels { readonly byteLength: number }
export interface PdfStoredItems extends PdfStoredPixels { readonly length: number }

export interface PdfEvaluatedImage {
  readonly name: string;
  readonly matrix: readonly [number, number, number, number, number, number];
  readonly width: number;
  readonly height: number;
  readonly colorSpace: string;
  readonly bitsPerComponent: number;
  readonly decodedRgba?: Uint8Array | undefined;
  readonly storedRgba?: PdfStoredPixels | undefined;
  /** Device RGB transfer tables applied only when painting, never to extracted samples. */
  readonly transferMaps?: readonly Uint8Array[] | undefined;
  readonly blendMode?: string | undefined;
  readonly clipPaths?: readonly PdfClipPath[] | undefined;
  readonly storedClipPaths?: PdfStoredClipPaths | undefined;
  readonly clipImages?: readonly PdfEvaluatedImage[] | undefined;
  readonly softMask?: PdfSoftMask | undefined;
  readonly clipRect?: readonly [number, number, number, number] | undefined;
}

export interface PdfLinkAnnotation {
  readonly rect: PdfRect;
  readonly uri?: string | undefined;
  readonly contents?: string | undefined;
  readonly destinationPage?: number | undefined;
  /** Explicit GoToR page number; uri holds the remote file name. */
  readonly remoteDestinationPage?: number | undefined;
}

export type PdfPaintOperation = {
  /** Paint produced by a Type3 glyph program, including nested forms and images. */
  readonly textSource?: boolean | undefined;
} & (
  | { readonly kind: "path"; readonly value: PdfEvaluatedPath;
      /** Raster capture of a glyph: retain text antialiasing and stroke rules. */
      readonly glyphOutline?: true }
  | { readonly kind: "image"; readonly value: PdfEvaluatedImage }
  | { readonly kind: "glyph"; readonly value: PdfPlacedGlyph }
  | { readonly kind: "group"; readonly value: PdfPaintGroup });

/** A transparency Form, composited after painting its children. */
export interface PdfPaintGroup {
  readonly operations: readonly PdfPaintOperation[];
  readonly storedOperations?: PdfStoredOperations | undefined;
  readonly alpha: number;
  readonly isolated?: boolean | undefined;
  readonly knockout?: boolean | undefined;
  /** Transformed Form BBox, used to bound a copied backdrop. */
  readonly bboxClip?: PdfClipPath | undefined;
  readonly blendMode?: string | undefined;
  readonly clipPaths?: readonly PdfClipPath[] | undefined;
  readonly storedClipPaths?: PdfStoredClipPaths | undefined;
  readonly clipImages?: readonly PdfEvaluatedImage[] | undefined;
  readonly clipRect?: readonly [number, number, number, number] | undefined;
  readonly softMask?: PdfSoftMask | undefined;
}

export interface PdfDisplayList {
  /** Physical size of a default user-space unit in multiples of 1/72 inch. */
  readonly userUnit?: number | undefined;
  readonly pageIndex: number;
  readonly width: number;
  readonly height: number;
  /** Lower-left MediaBox coordinates; painting and editing retain PDF coordinates. */
  readonly origin?: readonly [number, number] | undefined;
  /** Unrotated CropBox relative to the MediaBox origin, when supplied by a page. */
  readonly cropBox?: readonly [number, number, number, number] | undefined;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly glyphs: readonly PdfPlacedGlyph[];
  readonly paths: readonly PdfEvaluatedPath[];
  readonly images: readonly PdfEvaluatedImage[];
  /** Paints in content-stream order, including nested Forms and glyph outlines. */
  readonly operations?: readonly PdfPaintOperation[] | undefined;
  readonly annotations: readonly PdfLinkAnnotation[];
}

// ============================================================================
// Layer 3: High-Level Layout, Structure Tree & Extraction AST
// ============================================================================

export interface PdfTextWord {
  readonly text: string;
  readonly bbox: PdfRect;
  readonly fontSize?: number | undefined;
  readonly fontName?: string | undefined;
  readonly glyphs: readonly PdfPlacedGlyph[];
}

export interface PdfTextLine {
  readonly text: string;
  readonly bbox: PdfRect;
  readonly baselineY: number;
  readonly words: PdfTextWord[];
}

export interface PdfTextBlock {
  /** Reading-order flow; blocks in the same flow have no blank separator. */
  readonly flowIndex?: number;
  readonly kind: "heading" | "paragraph" | "list-item" | "code";
  readonly level?: number | undefined;
  readonly text?: string | undefined;
  readonly bbox: PdfRect;
  readonly lines: PdfTextLine[];
}

export interface PdfExtractedTableCell {
  readonly row: number;
  readonly col: number;
  readonly rowSpan: number;
  readonly colSpan: number;
  readonly text: string;
  readonly bbox: PdfRect;
}

export interface PdfExtractedTable {
  readonly pageIndex: number;
  readonly bbox: PdfRect;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly cells?: readonly PdfExtractedTableCell[] | undefined;
}

export interface PdfExtractedPage {
  readonly pageIndex: number;
  readonly width: number;
  readonly height: number;
  readonly rotation?: 0 | 90 | 180 | 270 | undefined;
  readonly blocks: PdfTextBlock[];
  readonly tables: readonly PdfExtractedTable[];
  readonly links?: readonly PdfLinkAnnotation[] | undefined;
}

/** UTF-16 offsets into the containing semantic node’s visible text. */
export interface PdfSemanticLink {
  readonly start: number;
  readonly end: number;
  readonly uri: string;
}

export type PdfSemanticNode =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string; readonly links?: readonly PdfSemanticLink[] | undefined }
  | { readonly kind: "paragraph"; readonly text: string; readonly links?: readonly PdfSemanticLink[] | undefined }
  | { readonly kind: "list"; readonly ordered: boolean; readonly start?: number; readonly items: string[] }
  | { readonly kind: "code-block"; readonly text: string }
  | { readonly kind: "table"; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly kind: "link"; readonly text: string; readonly uri: string }
  | { readonly kind: "image"; readonly pageIndex: number; readonly imageIndex: number; readonly bbox: PdfRect; readonly width: number; readonly height: number };

// ============================================================================
// Helper Constructors for COS AST
// ============================================================================

const textEncoder = new TextEncoder();

export function cosName(decoded: string, rawBytes?: Uint8Array, span?: ByteSpan): PdfCosName {
  return {
    kind: "name",
    decoded,
    rawBytes: rawBytes ?? textEncoder.encode(decoded),
    span,
  };
}

export function cosString(value: string | Uint8Array, span?: ByteSpan, memory?: PdfMemoryArena): PdfCosString {
  if (typeof value === "string") {
    // Follow PDFBox COSString: PDFDocEncoding when representable, otherwise UTF-16BE.
    let needsUtf16 = false;
    for (let i = 0; i < value.length; i++) {
      if (!PDF_DOC_ENCODING_REVERSE.has(value.charCodeAt(i))) {
        needsUtf16 = true;
        break;
      }
    }
    memory?.retain(256 + (needsUtf16 ? 2 + value.length * 2 : value.length));
    if (needsUtf16) {
      const bytes = new Uint8Array(2 + value.length * 2);
      bytes[0] = 0xfe;
      bytes[1] = 0xff;
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        bytes[2 + i * 2] = (code >>> 8) & 0xff;
        bytes[2 + i * 2 + 1] = code & 0xff;
      }
      return { kind: "string", format: "hex", bytes, span };
    }
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
      bytes[i] = PDF_DOC_ENCODING_REVERSE.get(value.charCodeAt(i))!;
    }
    return { kind: "string", format: "literal", bytes, span };
  }
  return { kind: "string", format: "literal", bytes: value, span };
}

export function cosHexString(hexOrBytes: string | Uint8Array, span?: ByteSpan): PdfCosString {
  if (typeof hexOrBytes === "string") {
    let clean = "";
    for (let i = 0; i < hexOrBytes.length; i++) {
      const ch = hexOrBytes[i]!;
      if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n" && ch !== "\f") {
        clean += ch;
      }
    }
    const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
    const bytes = new Uint8Array(padded.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return { kind: "string", format: "hex", bytes, span };
  }
  return { kind: "string", format: "hex", bytes: hexOrBytes, span };
}

export function cosDict(
  entriesOrRecord:
    | readonly PdfDictEntry[]
    | ReadonlyArray<readonly [string, PdfCosNode]>
    | Record<string, PdfCosNode | undefined> = [],
  span?: ByteSpan
): PdfCosDict {
  if (Array.isArray(entriesOrRecord)) {
    const normalized: PdfDictEntry[] = entriesOrRecord.map(entry =>
      Array.isArray(entry) ? { key: cosName(entry[0]), value: entry[1] } : (entry as PdfDictEntry)
    );
    return { kind: "dict", entries: normalized, span };
  }
  const rec = entriesOrRecord as Record<string, PdfCosNode | undefined>;
  const entries: PdfDictEntry[] = [];
  for (const [k, v] of Object.entries(rec)) {
    if (v !== undefined) {
      entries.push({ key: cosName(k), value: v });
    }
  }
  return { kind: "dict", entries, span };
}

export function cosStream(
  dataOrDict: Uint8Array | PdfCosDict,
  optionsOrData: { dict?: PdfCosDict; compress?: boolean; compressionLevel?: number | undefined; memory?: PdfMemoryArena | undefined } | Uint8Array = {},
  span?: ByteSpan
): PdfCosStream {
  const data = dataOrDict instanceof Uint8Array ? dataOrDict : (optionsOrData as Uint8Array);
  const options: { dict?: PdfCosDict; compress?: boolean; compressionLevel?: number | undefined; memory?: PdfMemoryArena | undefined } =
    dataOrDict instanceof Uint8Array
      ? (optionsOrData as { dict?: PdfCosDict; compress?: boolean; compressionLevel?: number | undefined; memory?: PdfMemoryArena | undefined })
      : { dict: dataOrDict };
  options.memory?.retain(256 + (options.dict?.entries.length ?? 0) * 128);
  const entries = options.dict ? [...options.dict.entries] : [];
  const setEntry = (name: string, value: PdfCosNode) => {
    const idx = entries.findIndex(e => e.key.decoded === name);
    if (idx >= 0) entries[idx] = { key: cosName(name), value };
    else entries.push({ key: cosName(name), value });
  };
  if (options.compress) {
    const compressed = encodeFlate(data, options.memory, options.compressionLevel);
    setEntry("Filter", cosName("FlateDecode"));
    setEntry("Length", cosNumber(compressed.length));
    return {
      kind: "stream",
      dict: { kind: "dict", entries },
      rawBytes: compressed,
      decodedBytes: data,
      span,
    };
  }
  setEntry("Length", cosNumber(data.length));
  const hasExplicitFilter = entries.some(
    e => e.key.decoded === "Filter" || e.key.decoded === "F"
  );
  return {
    kind: "stream",
    dict: { kind: "dict", entries },
    rawBytes: data,
    ...(hasExplicitFilter ? {} : { decodedBytes: data }),
    span,
  };
}

export function dictGet(dict: PdfCosDict, key: string): PdfCosNode | undefined {
  if (dict.storedEntries) throw new TypeError("Stored dictionary requires asynchronous access");
  // Last key wins per PDF recovery rules
  for (let i = dict.entries.length - 1; i >= 0; i--) {
    if (dict.entries[i]!.key.decoded === key) {
      return dict.entries[i]!.value;
    }
  }
  return undefined;
}

export function dictSet(dict: PdfCosDict, key: string, value: PdfCosNode): void {
  if (dict.storedEntries) throw new TypeError("Stored dictionary requires asynchronous access");
  for (let i = dict.entries.length - 1; i >= 0; i--) {
    if (dict.entries[i]!.key.decoded === key) {
      dict.entries[i] = { key: cosName(key), value };
      return;
    }
  }
  dict.entries.push({ key: cosName(key), value });
}

export function dictDelete(dict: PdfCosDict, key: string): void {
  if (dict.storedEntries) throw new TypeError("Stored dictionary requires asynchronous access");
  for (let i = dict.entries.length - 1; i >= 0; i--) {
    if (dict.entries[i]!.key.decoded === key) {
      dict.entries.splice(i, 1);
    }
  }
}

/** Buffered convenience result with bounded decoder scratch. */
export function decodePdfString(node: PdfCosString): string {
  const decoder = new PdfStringDecoder(); let text = "";
  for (const part of decoder.push(node.bytes)) text += part;
  for (const part of decoder.finish()) text += part;
  return text;
}

/** Decode caller-owned string bytes without constructing a complete byte or
 * character buffer. Keep backing alive until this iterator closes. */
export async function* decodeStoredPdfString(value: PdfStoredBytes, signal?: AbortSignal): AsyncGenerator<string, void, void> {
  if (!Number.isSafeInteger(value.position) || value.position < 0 || !Number.isSafeInteger(value.byteLength) || value.byteLength < 0 || !Number.isSafeInteger(value.position + value.byteLength)) throw new RangeError("Invalid stored PDF string range");
  signal?.throwIfAborted();
  const decoder = new PdfStringDecoder();
  for (let offset = 0; offset < value.byteLength; offset += 4096) {
    signal?.throwIfAborted();
    const length = Math.min(4096, value.byteLength - offset);
    const part = await value.storage.read(value.position + offset, length, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    if (!(part instanceof Uint8Array) || part.length !== length) throw new Error("Incomplete stored PDF string");
    // A consumer may perform another capability read while suspended at yield.
    for (const text of decoder.push(new Uint8Array(part))) { signal?.throwIfAborted(); yield text; }
    if ((offset + 4096) % 65536 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
  }
  for (const text of decoder.finish()) { signal?.throwIfAborted(); yield text; }
}
