/** PDF.js CFF parser and path compiler; see THIRD_PARTY_NOTICES.md. */
export class Stream { constructor(bytes: Uint8Array); dict?: Dict; }
export class FlateStream {
  constructor(stream: Stream, length?: number);
  buffer: Uint8Array;
  minBufferLength: number;
  ensureBuffer(requested: number): Uint8Array;
  getBytes(): Uint8Array;
}
export interface CffDict { hasName(name: string): boolean; removeByName(name: string): void; getByName(name: "FontMatrix"): number[] | undefined; getByName(name: string): unknown; setByName(name: string, value: unknown): void; privateDict?: CffDict; subrsIndex?: { objects: Uint8Array[] }; }
export interface CffFont {
  header: { major: number; minor: number; hdrSize: number; offSize: number };
  names: string[];
  strings: { count: number; get(index: number): string };
  topDict: CffDict;
  charset: { charset: Array<string | number> };
  encoding: { encoding: Record<number, number> } | null;
  charStrings: { objects: Uint8Array[] };
  globalSubrIndex: { objects: Uint8Array[] };
  widths: number[];
  isCIDFont: boolean;
  fdSelect: unknown;
  fdArray: CffDict[];
}
export class CFFStrings { get(index: number): string; }
export class CFFParser {
  constructor(stream: Stream, properties: Record<string, unknown>, seacAnalysisEnabled: boolean, onAllocation?: (bytes: number) => void);
  parse(): CffFont;
  parseCharStringSteps(state: { callDepth: number; stackSize: number; stack: { get(index: number): number | undefined | Promise<number | undefined>; set(index: number, value: number | undefined): void | Promise<void>; slice(start: number, end: number): Promise<Array<number | undefined>> }; hints: number; firstStackClearing: boolean; seac: Array<number | undefined> | null; width: number | null | undefined; hasVStems: boolean }, data: CffRepairSource, localSubrIndex: {count: number; get(index: number): Promise<CffRepairSource | undefined>} | null, globalSubrIndex: {count: number; get(index: number): Promise<CffRepairSource | undefined>} | null): Generator<Promise<unknown> | number | undefined, boolean, unknown>;
  parseCharsets(offset: number, count: number, strings: CFFStrings | null, cid: boolean): { predefined: boolean; charset: Array<string | number> };
  parseEncoding(offset: number, properties: Record<string, unknown>, strings: CFFStrings, charset: null): { encoding: Record<number, number> };
  parseFDSelect(offset: number, count: number): { format: number; fdSelect: number[] };
}
export class CFFCompiler { constructor(cff: CffFont); compile(): number[]; }
export interface CffCodeSource { readonly length: number; byte(at: number): number | undefined | Promise<number | undefined>; int(at: number, bytes: 2 | 4): Promise<number>; }
export interface CffRepairSource extends CffCodeSource { parserInt(at: number, bytes: 2 | 4): Promise<number>; writeByte(index: number, value: number): Promise<void>; copyWithin(target: number, start: number, end?: number): Promise<void>; fill(value: number, start?: number, end?: number): Promise<void>; }
export interface CffOperandStack { length: number; push(value: number): void | Promise<void>; pop(): number | undefined | Promise<number | undefined>; shift(): number | undefined | Promise<number | undefined>; }
export class Type2Compiled {
  constructor(info: Record<string, unknown>, cmap: Array<{ start: number; end: number; idDelta: number }>, fontMatrix: number[]);
  glyphCommands(code: Uint8Array, glyphId: number, onAllocation?: (bytes: number) => void): Generator<ArrayLike<number>>;
  glyphCommands(code: CffCodeSource, glyphId: number, onAllocation?: (bytes: number) => void): Generator<ArrayLike<number> | Promise<unknown>, void, unknown>;
  glyphCommands(code: Uint8Array | CffCodeSource, glyphId: number, onAllocation: ((bytes: number) => void) | undefined, createStack: (depth: number) => CffOperandStack): Generator<ArrayLike<number> | Promise<unknown>, void, unknown>;
  compileGlyph(code: Uint8Array, glyphId: number, onAllocation?: (bytes: number) => void): ArrayLike<number>;
}
export function getGlyphsUnicode(): Record<string, number>;
export function getDingbatsGlyphsUnicode(): Record<string, number>;
export const SymbolSetEncoding: string[];
export const ZapfDingbatsEncoding: string[];
export const DrawOPS: { moveTo: number; lineTo: number; curveTo: number; quadraticCurveTo: number; closePath: number };
export const WinAnsiEncoding: string[];
export const MacStandardGlyphOrdering: string[];
export function encodeToXmlString(value: string): string;
export class DeviceCmykCS {
  getRgb(src: ArrayLike<number>, srcOffset: number): Uint8ClampedArray;
}
export class CalGrayCS {
  constructor(whitePoint: number[], blackPoint?: number[], gamma?: number);
  readonly name: "CalGray";
  getRgb(src: ArrayLike<number>, srcOffset: number): Uint8ClampedArray;
}
export class CalRGBCS {
  constructor(whitePoint: number[], blackPoint?: number[], gamma?: number[], matrix?: number[]);
  readonly name: "CalRGB";
  getRgb(src: ArrayLike<number>, srcOffset: number): Uint8ClampedArray;
}
export class LabCS {
  constructor(whitePoint: number[], blackPoint?: number[], range?: number[]);
  readonly name: "Lab";
  readonly amin: number;
  readonly amax: number;
  readonly bmin: number;
  readonly bmax: number;
  getRgb(src: ArrayLike<number>, srcOffset: number): Uint8ClampedArray;
}
export class PageViewport {
  constructor(options: { viewBox: number[]; userUnit: number; scale: number; rotation: number; offsetX?: number; offsetY?: number; dontFlip?: boolean });
  readonly width: number;
  readonly height: number;
  readonly transform: [number, number, number, number, number, number];
  convertToViewportPoint(x: number, y: number): [number, number];
}
export function getMetrics(): Record<string, number | (() => Record<string, number>)>;

export function getEncoding(name: string): string[] | null;

export class StringStream extends Stream { constructor(value: string); }
export interface Type1Properties extends Record<string, unknown> {
  fontMatrix: number[];
  bbox: number[];
}
export class Type1Font {
  constructor(name: string, stream: Stream, properties: Type1Properties, onAllocation?: (bytes: number) => void);
  readonly data: ArrayLike<number>;
  readonly cff: CffFont;
  seacs: Map<number, number[]>;
  getCharset(): string[];
  getGlyphMapping(properties: Type1Properties): Map<number, number>;
}
export class Type1Parser {
  constructor(stream: Stream, encrypted: boolean, seacAnalysisEnabled: boolean, onAllocation?: (bytes: number) => void);
  readCharStrings(bytes: Uint8Array, lenIV: number): Uint8Array;
  getToken(): string | null;
  readNumber(): number;
  readBoolean(): number;
  readNumberArray(): number[];
  extractFontHeader(properties: Record<string, unknown>): void;
  extractFontProgram(properties: Record<string, unknown>): Type1Program;
  extractCidKeyedFontProgram(properties: Record<string, unknown>): Type1Program | null;
}
export interface Type1Program {
  subrs: number[][];
  charstrings: Array<{ glyphName: string; width: number; charstring: number[] }>;
  properties: { privateData: Map<string, unknown> };
}

export class CMap {
  vertical: boolean;
  constructor(builtInCMap?: boolean, onAllocation?: (bytes: number) => void);
  codespaceRanges: number[][];
  numCodespaceRanges: number;
  addCodespaceRange(length: number, low: number, high: number): void;
  mapOne(source: number, target: number | string): void;
  lookup(code: number): number | string | undefined;
  mapBfRange(low: number, high: number, destination: string): void;
  mapBfRangeToArray(low: number, high: number, destinations: Array<string | number>): void;
  mapCidRange(low: number, high: number, destination: number): void;
  forEach(callback: (code: number, value: number | string) => void): void;
  readCharCode(value: Pick<string, "charCodeAt">, offset: number, result: { charcode: number; length: number }): void;
}

export class Dict {
  constructor();
  set(key: string, value: unknown): void;
  get(key: string): unknown;
  getKeys(): string[];
}
export class Name {
  static get(name: string): Name;
  readonly name: string;
}
export class PDF17 {
  _hash(password: Uint8Array, input: Uint8Array, userBytes: Uint8Array): Uint8Array;
}
export class PDF20 extends PDF17 {}
export class MeshShading {
  constructor(shadingType: number, stream: Stream, context: {
    onAllocation?: ((bytes: number) => void) | undefined;
    bitsPerCoordinate: number;
    bitsPerComponent: number;
    bitsPerFlag: number;
    decode: number[];
    colorFn: null;
    colorSpace: { numComps: number; getRgb(components: Float32Array, offset: number): Uint8Array };
    numComps: number;
  }, verticesPerRow: number);
  getIR(): ["Mesh", number, Float32Array, Uint8Array, number, number[], null, null];
}
export function saslPrep(value: string): string;
export function buildPostScriptJsFunction(source: string, domain: readonly number[], range: readonly number[]):
  (src: readonly number[], srcOffset: number, dest: number[], destOffset: number) => void;
export class CipherTransformFactory {
  matchesOwnerPassword(): boolean;
  readonly passwordType: "user" | "owner" | undefined;
  readonly userPasswordBytes: Uint8Array | undefined;
  readonly dict: Dict;
  readonly cf: Dict | null;
  readonly stmf: Name;
  readonly strf: Name;
  readonly eff: Name;
  constructor(dict: Dict, fileId: string, password?: string | Uint8Array, encryptionKey?: Uint8Array);
  readonly encryptionKey: Uint8Array | null;
  readonly encryptMetadata: boolean;
  readonly algorithm: number;
  createCipherTransform(number: number, generation: number): {
    readonly stringFilterName: Name | null;
    resolveCipher(filter: Name | null): new () => { decryptBlock(data: Uint8Array, finalize: boolean): Uint8Array };
    decryptString(value: string): string;
    encryptString(value: string): string;
    createStream(stream: Stream, length: number | null, filter?: Name | null): {
      getBytes(): Uint8Array;
      decrypt(data: Uint8Array, finalize: boolean): Uint8Array;
    };
  };
}

export class MeshStreamReader {
  constructor(stream: Stream, context: ConstructorParameters<typeof MeshShading>[2]);
  stream: Stream;
  bufferLength: number;
  readFlag(): number;
  readCoordinate(): [number, number];
  readComponents(): Uint8Array;
  readComponentValues(): Float32Array;
  align(): void;
}

export interface MeshPatch {coordinates: Float64Array; colors: Uint8Array}
export class MeshPatchDecoder {
  decode(type: 6 | 7, reader: Pick<MeshStreamReader,"readCoordinate"|"readComponents">, flag: number): MeshPatch;
  static vertices(patch: MeshPatch, bounds: number[]): {positions: Float32Array; colors: Uint8Array; vertexCount: number};
}

export const PostScriptToken: Readonly<Record<string,number>>;
export class PSStackBasedInterpreter {
  push(value:number,integer?:boolean):void;
  execute(op:number):void;
  pop():number;
  result(range:readonly number[]):number[];
}

export interface Type1ConversionStep { readonly error: boolean; readonly next?: number; readonly done?: boolean; readonly call?: CffCodeSource & {readonly start: number}; }
export class StoredType1CharString {
  constructor(stack: {readonly length:number;get(index:number):number|undefined|Promise<number|undefined>;push(...values:Array<number|undefined>):Promise<void>;pop():Promise<number|undefined>;at(index:number):Promise<number|undefined>;splice(start:number,count:number):Promise<Array<number|undefined>>;clear():void},output:{push(...bytes:number[]):Promise<void>});
  width:number;
  lsb:number;
  flexing:boolean;
  seac:Array<number|undefined>|undefined;
  convertStep(encoded:CffCodeSource,subrs:{get(index:number):Promise<(CffCodeSource & {readonly start:number})|undefined>},seacAnalysisEnabled:boolean,position:number):Generator<Promise<unknown>|number|undefined,Type1ConversionStep,unknown>;
}

export function recoverGlyphName(name:string,glyphsUnicode:Record<string,number>):string;

export class PostScriptTypeError extends Error {}
