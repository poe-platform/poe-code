import { UnicodeCMap } from "./unicode-cmap.js";
import { UNIGB_H, UNIGB_V } from "./unigb-data.js";
import { UNIKS_H, UNIKS_V } from "./uniks-data.js";
import { UNICNS_H, UNICNS_V } from "./unicns-data.js";
import { UNIJIS_H, UNIJIS_V } from "./unijis-data.js";
import { UNIGB_UCS2_H, UNIGB_UCS2_V } from "./unigb-ucs2-data.js";
import { UNIJIS_UCS2_H, UNIJIS_UCS2_V } from "./unijis-ucs2-data.js";
import { UNIKS_UCS2_H, UNIKS_UCS2_V } from "./uniks-ucs2-data.js";
import { ADOBE_JAPAN1_UNICODE } from "./adobe-japan1.js";
import { PdfDictionaryCursor, type PdfDictionaryEntryRequest } from "../content/dictionary-cursor.js";
import type { StoredFontEncoding } from "./stored-encoding.js";
import { StoredFontWidths } from "./stored-widths.js";
import type { StoredCffFont } from "./stored-cff.js";
import type { StoredTrueTypeFont } from "./stored-truetype.js";
import type {StoredCMap} from "./stored-cmap.js";
import type { StoredCidMap } from "./stored-cid-map.js";
import { FontWidths } from "./widths.js";
import { PdfFontAllocation, type PdfFontAllocationOptions } from "./memory.js";
import { getEncoding, getMetrics, type Type1Properties, type CMap } from "../vendor/pdfjs-fonts.mjs";
import { parseEmbeddedType1Font } from "./type1.js";
import { parseEmbeddedCffFont, type EmbeddedCffFont } from "./cff.js";
import { getStandardFontOutlines, type StandardFontOutlines } from "./standard-outlines.js";
import { dictGet, cosDict, decodePdfString, type PdfCosNode, type PdfCosDict, type PdfCosArray, type PdfCosRef, type PdfCosStream, type PdfPixelStorage, type PdfStoredItems } from "../ast.js";
import type { ParsedCosDocument } from "../cos/parser.js";
import { PdfError } from "../errors.js";
import { parseCharacterCMap, parseToUnicodeCMap, type ParsedToUnicodeCMap } from "./cmap.js";
import { parseTrueTypeFont, type ParsedTrueTypeFont } from "./truetype.js";
import { buildFontEncodingDifferencesMap, buildFontEncodingGlyphNamesMap, resolveGlyphNameOptional, normalizeStandard14FontName, STANDARD_14_FONTS } from "./standard14.js";
const UNICODE_CMAP_RANGES = new Map<string, readonly [Uint32Array, Uint32Array]>([
  ["UniGB-UTF16", [UNIGB_H, UNIGB_V]],
  ["UniJIS-UTF16", [UNIJIS_H, UNIJIS_V]],
  ["UniKS-UTF16", [UNIKS_H, UNIKS_V]],
  ["UniCNS-UTF16", [UNICNS_H, UNICNS_V]],
  ["UniGB-UCS2", [UNIGB_UCS2_H, UNIGB_UCS2_V]],
  ["UniJIS-UCS2", [UNIJIS_UCS2_H, UNIJIS_UCS2_V]],
  ["UniKS-UCS2", [UNIKS_UCS2_H, UNIKS_UCS2_V]],
]);
type Matrix6 = [number, number, number, number, number, number];
export type FontResolutionRequest = {kind:"dictionary-value";dict:PdfCosDict;key:string} | PdfDictionaryEntryRequest | {kind:"font-encoding";array:PdfCosArray} | {kind:"font-label";lookup:(code:number)=>Promise<string|undefined>;code:number} | {kind:"array-item"; items:PdfStoredItems; position:number} | {kind:"font-width-set";widths:StoredFontWidths;first:number;width:number;last?:number} | {kind:"truetype-map";font:StoredTrueTypeFont;code?:number;name?:string} | { kind: "resolve"; node: PdfCosNode | undefined; storeRootArray?:boolean; storeRootDictionary?:boolean; arrayPathPrefix?:readonly string[] } | { kind: "decode"; stream: PdfCosStream; encodingName?: string | undefined; composite?: boolean; differences?: ReadonlyMap<number,string>; storedEncoding?:StoredFontEncoding; type1Properties?: Type1Properties; purpose?: "type1" | "cid-map" | "unicode-cmap" | "encoding-cmap" | "truetype" | "cff" };
export type FontResolutionResult = StoredFontEncoding | StoredCffFont | StoredTrueTypeFont | PdfCosNode | Uint8Array | StoredCidMap | StoredCMap | ParsedToUnicodeCMap | CMap | undefined;
/** Keep unused definition fields in caller backing. */
function* field(dict: PdfCosDict, key: string): Generator<FontResolutionRequest, PdfCosNode | undefined, FontResolutionResult> {
  if (!dict.storedEntries) return dictGet(dict, key);
  const value = yield {kind:"dictionary-value", dict, key};
  if (value && !("kind" in value)) throw new TypeError("Expected a font dictionary value");
  return value;
}
function* resolve(node: PdfCosNode | undefined, storeRootArray = false, storeRootDictionary = false, arrayPathPrefix?: readonly string[]): Generator<FontResolutionRequest, PdfCosNode | undefined, FontResolutionResult> {
  const value = yield { kind: "resolve", node, storeRootArray, storeRootDictionary, ...(arrayPathPrefix ? {arrayPathPrefix} : {}) };
  if (value && !("kind" in value)) throw new TypeError("Font lookup returned stream bytes instead of a COS value");
  return value;
}
function* resolveDict(node: PdfCosNode | undefined, backed = false, path?: readonly string[]): Generator<FontResolutionRequest, PdfCosDict | undefined, FontResolutionResult> {
  const value = yield* resolve(node, false, backed, path); return value?.kind === "dict" ? value : value?.kind === "stream" ? value.dict : undefined;
}
function* resolveArray(node: PdfCosNode | undefined, backed = false): Generator<FontResolutionRequest, PdfCosArray | undefined, FontResolutionResult> {
  const value = yield* resolve(node, backed); return value?.kind === "array" ? value : undefined;
}

function arrayCursor(array: PdfCosArray) {
  let index = 0, position = array.storedItems?.position ?? -1;
  return {
    get remaining() { return (array.storedItems?.length ?? array.items.length) - index; },
    *next(): Generator<FontResolutionRequest, PdfCosNode | undefined, FontResolutionResult> {
      if (index >= (array.storedItems?.length ?? array.items.length)) return undefined;
      index++;
      if (!array.storedItems) return array.items[index - 1];
      const record = (yield {kind:"array-item", items:array.storedItems, position}) as PdfCosArray;
      const next = record.items[1];
      if (next?.kind !== "number") throw new Error("Invalid font array record");
      position = next.value;
      if (index === array.storedItems.length && position !== -1) throw new Error("Invalid stored array terminator");
      return record.items[0];
    }
  };
}

export interface ResolvedPageFont {
  readonly name: string;
  readonly baseFont: string;
  readonly subtype: string;
  readonly isTwoByteCid: boolean;
  readonly cmap?: ParsedToUnicodeCMap | undefined;
  readonly cidUnicode?: readonly string[] | undefined;
  readonly isUnicodeEncoding?: boolean;
  readonly hasIdentityToUnicode?: boolean;
  readonly storedCMap?: StoredCMap | undefined;
  readonly storedEncodingCMap?: StoredCMap | undefined;
  readonly encodingCMap?: CMap | undefined;
  readonly differences: ReadonlyMap<number, string>;
  readonly glyphNames: ReadonlyMap<number, string>;
  readonly storedEncoding?: StoredFontEncoding;
  readonly widths: Pick<ReadonlyMap<number, number>, "get" | "has"> | StoredFontWidths;
  readonly defaultWidth: number;
  readonly verticalMetrics?: {
    readonly originY: number;
    readonly advance: number;
    readonly widths?: readonly [ResolvedPageFont["widths"], ResolvedPageFont["widths"], ResolvedPageFont["widths"]];
  };
  readonly ascent: number;
  readonly descent: number;
  readonly bboxTop?: number;
  readonly bboxBottom?: number;
  readonly fontMatrix?: Matrix6 | undefined;
  readonly type3TextScale?: number;
  readonly type3HtmlScale?: number;
  readonly type3WidthScale?: number;
  readonly charProcs?: PdfCosDict | undefined;
  readonly fontResources?: PdfCosDict | undefined;
  readonly embeddedCff?: EmbeddedCffFont | StoredCffFont | undefined;
  readonly storedTrueType?: StoredTrueTypeFont | undefined;
  readonly embeddedTrueType?: ParsedTrueTypeFont | undefined;
  readonly cidToGid?: Uint16Array | undefined;
  readonly storedCidToGid?: StoredCidMap | undefined;
  readonly simpleToGid?: ReadonlyMap<number, number> | undefined;
  readonly standardOutlines?: StandardFontOutlines | undefined;
}

export function* resolvePageFontsSteps(rootRef: PdfCosRef | undefined, resourcesDict: PdfCosDict | undefined, selectedName?: string, options: Pick<PdfFontAllocationOptions, "onAllocation"> & {resourceStorage?:PdfPixelStorage;signal?:AbortSignal} = {}): Generator<FontResolutionRequest, Map<string, ResolvedPageFont>, FontResolutionResult> {
    const allocation = new PdfFontAllocation(options);
    const allocationOptions = { onAllocation: (bytes: number) => allocation.admit(bytes) };
    const fonts = new Map<string, ResolvedPageFont>();
    const catalog = (yield* resolveDict(rootRef));
    const acroForm = catalog ? (yield* resolveDict((yield* field(catalog, "AcroForm")))) : undefined;
    const drDict = acroForm ? (yield* resolveDict((yield* field(acroForm, "DR")))) : undefined;
    const drFontDict = drDict ? (yield* resolveDict((yield* field(drDict, "Font")), true)) : undefined;
    const pageFontDict = resourcesDict ? (yield* resolveDict((yield* field(resourcesDict, "Font")), true)) : undefined;
    for (const dictionary of [drFontDict, pageFontDict]) {
      if (!dictionary) continue;
      const cursor = new PdfDictionaryCursor(dictionary);
      for (;;) {
        const item = yield* cursor.next();
        if (item.done) break;
        const entry = item.value;
        const fName = entry.key.decoded;
        if (selectedName !== undefined && fName !== selectedName)
            continue;
        const fObj = (yield* resolveDict(entry.value, true));
        if (!fObj)
            continue;
        allocation.admit(1024);
        const subtypeNode = (yield* resolve((yield* field(fObj, "Subtype"))));
        const subtype = subtypeNode?.kind === "name" ? subtypeNode.decoded : "Type1";
        const baseFontNode = (yield* resolve((yield* field(fObj, "BaseFont"))));
        const baseFont = baseFontNode?.kind === "name" ? baseFontNode.decoded : "Helvetica";
        let cmap: ParsedToUnicodeCMap | undefined;
        let storedCMap: StoredCMap | undefined;
        const toUniNode = (yield* resolve((yield* field(fObj, "ToUnicode"))));
        const hasIdentityToUnicode = subtype === "Type0" && toUniNode?.kind === "name" &&
            (toUniNode.decoded === "Identity-H" || toUniNode.decoded === "Identity-V");
        if (toUniNode?.kind === "stream") {
            try {
                const value=yield {kind:"decode",stream:toUniNode,purpose:"unicode-cmap"};
                if(value instanceof Uint8Array)cmap=parseToUnicodeCMap(value,allocationOptions);
                else if(value&&"storedCMap" in value)storedCMap=value;
                else if(value&&"iterateBytes" in value)cmap=value;
                else throw new TypeError("Font decoder did not return a Unicode CMap");
            }
            catch (error) {
                allocation.rethrowAllocationFailure(error);
                if (error instanceof PdfError && error.code === "E_LIMIT")
                    throw error;
                // PDF.js readToUnicode ignores a damaged optional mapping: the font's
                // character-code/CID mapping can still supply its visible outlines.
            }
        }
        let encNode = yield* resolve(yield* field(fObj, "Encoding"), false, true);
        let differenceArray: PdfCosNode | undefined;
        if (encNode?.kind === "dict") {
            differenceArray = yield* field(encNode, "Differences");
            if (differenceArray?.kind === "ref") differenceArray = yield* resolve(differenceArray, true);
            const baseEncoding = yield* field(encNode, "BaseEncoding");
            // The synchronous encoding helpers consume only these two fields.
            encNode = cosDict({...(baseEncoding ? {BaseEncoding:baseEncoding} : {}), ...(differenceArray ? {Differences:differenceArray} : {})});
        }
        let storedEncoding:StoredFontEncoding|undefined;
        if(options.resourceStorage && differenceArray?.kind === "array") {
            const value=yield {kind:"font-encoding",array:differenceArray};
            if(!value || !("storedEncoding" in value))throw new TypeError("Expected stored font encoding");
            storedEncoding=value;
        }
        allocation.admit(32768 + (!storedEncoding && differenceArray?.kind === "array" ? differenceArray.items.length * 128 : 0));
        const differences = storedEncoding ? new Map<number,string>() : buildFontEncodingDifferencesMap(encNode);
        const glyphNames = storedEncoding ? new Map<number,string>() : buildFontEncodingGlyphNamesMap(encNode);
        const baseEncoding = encNode?.kind === "dict" ? (yield* resolve((yield* field(encNode, "BaseEncoding")))) : encNode;
        const encoding = subtype !== "Type0" && baseEncoding?.kind === "name" ? getEncoding(baseEncoding.decoded) : undefined;
        if (encoding) {
            // Explicit Differences (including empty labels) and ToUnicode take precedence.
            for (let code = 0; code < encoding.length; code++) {
                const unicode = resolveGlyphNameOptional(encoding[code]!);
                if (unicode !== undefined && !differences.has(code))
                    differences.set(code, unicode);
            }
        }
        function* glyphName(code:number):Generator<FontResolutionRequest,string|undefined,FontResolutionResult>{
            if(!storedEncoding)return glyphNames.get(code);
            const result=yield {kind:"font-label",lookup:storedEncoding.glyphName,code};
            return result && "kind" in result && result.kind==="name" ? result.decoded : undefined;
        }
        let encodingCMap:CMap|undefined;
        let storedEncodingCMap:StoredCMap|undefined;
        if(subtype==="Type0"&&encNode?.kind==="stream"){
          const value=yield {kind:"decode",stream:encNode,purpose:"encoding-cmap"};
          if(value instanceof Uint8Array)encodingCMap=parseCharacterCMap(value,allocationOptions);
          else if(value&&"storedCMap" in value)storedEncodingCMap=value;
          else if(value&&"lookup" in value)encodingCMap=value;
          else throw new TypeError("Font decoder did not return an encoding CMap");
        }
        if (subtype === "Type0" && encNode?.kind === "name" &&
            (encNode.decoded.endsWith("-H") || encNode.decoded.endsWith("-V"))) {
            const ranges = UNICODE_CMAP_RANGES.get(encNode.decoded.slice(0, -2));
            if (ranges) encodingCMap = new UnicodeCMap(...ranges,
                encNode.decoded.endsWith("-V"), allocationOptions.onAllocation, encNode.decoded.includes("-UCS2-"));
        }
        const widths = options.resourceStorage ? new StoredFontWidths(options.resourceStorage,{...allocationOptions,...(options.signal?{signal:options.signal}:{})}) : new FontWidths(allocation);
        function* setWidth(first:number,width:number,last=first,table:FontWidths|StoredFontWidths=widths):Generator<FontResolutionRequest,void,FontResolutionResult>{
            if(table instanceof StoredFontWidths)yield {kind:"font-width-set",widths:table,first,width,last};
            else table.set(first,width,last);
        }
        let defaultWidth = 556;
        let verticalMetrics: ResolvedPageFont["verticalMetrics"];
        const vertical = subtype === "Type0" && (encNode?.kind === "name"
            ? encNode.decoded.endsWith("-V") : (encodingCMap?.vertical ?? storedEncodingCMap?.vertical ?? false));
        let type3TextScale = 1, type3WidthPriority = 0;
        // ToUnicode labels codes; only the font's encoding determines their width.
        const isTwoByteCid = subtype === "Type0";
        let fontMatrix: Matrix6 | undefined;
        let textMatrixX = 0.001, textMatrixY = 0.001;
        let charProcs: PdfCosDict | undefined;
        let fontResources: PdfCosDict | undefined;
        if (subtype === "Type3") {
            const fmArr = yield* resolveArray(yield* field(fObj, "FontMatrix"), true);
            if (fmArr && (fmArr.storedItems?.length ?? fmArr.items.length) >= 6) {
                const cursor = arrayCursor(fmArr);
                fontMatrix = [0.001, 0, 0, 0.001, 0, 0];
                for (let i = 0; i < 6; i++) {
                    const value = yield* resolve(yield* cursor.next());
                    if (value?.kind === "number") {
                        fontMatrix[i] = value.value;
                        if (i === 0 || i === 3) {
                            // Poppler accumulates decimal digits. Preserve its rounding
                            // for extraction thresholds without changing paint geometry.
                            let number = 0, scale = 0, sign = 1;
                            for (const char of value.raw) {
                                if (char === "-") sign = -1;
                                else if (char === ".") scale = 0.1;
                                else if (char >= "0" && char <= "9") {
                                    const digit = char.charCodeAt(0) - 48;
                                    if (scale) { number += digit * scale; scale *= 0.1; }
                                    else number = number * 10 + digit;
                                }
                            }
                            if (i === 0) textMatrixX = number * sign;
                            else textMatrixY = number * sign;
                        }
                    }
                }
            }
            else {
                fontMatrix = [0.001, 0, 0, 0.001, 0, 0];
            }
            charProcs = (yield* resolveDict((yield* field(fObj, "CharProcs")), true));
            fontResources = (yield* resolveDict((yield* field(fObj, "Resources")), false, ["Resources"]));
        }
        const type3Scale1000 = subtype === "Type3" && fontMatrix
            ? Math.hypot(fontMatrix[0], fontMatrix[1]) * 1000
            : 1;
        const descendants = subtype === "Type0" ? yield* resolveArray(yield* field(fObj, "DescendantFonts"), true) : undefined;
        const cidDict = descendants ? yield* resolveDict(yield* arrayCursor(descendants).next(), true) : undefined;
        // These named CMaps encode Unicode values, not Identity-H/V CIDs.
        const isUnicodeEncoding = subtype === "Type0" && encNode?.kind === "name" &&
            encodingCMap instanceof UnicodeCMap;
        let cidUnicode: readonly string[] | undefined;
        const usesCids = encodingCMap || storedEncodingCMap || (encNode?.kind === "name" &&
            (encNode.decoded === "Identity-H" || encNode.decoded === "Identity-V"));
        if (cidDict && usesCids && !cmap && !storedCMap) {
            const systemInfo = yield* resolveDict(yield* field(cidDict, "CIDSystemInfo"), true);
            if (systemInfo) {
                const registry = yield* resolve(yield* field(systemInfo, "Registry"));
                const ordering = yield* resolve(yield* field(systemInfo, "Ordering"));
                if (registry?.kind === "string" && decodePdfString(registry) === "Adobe" &&
                    ordering?.kind === "string" && decodePdfString(ordering) === "Japan1") {
                    cidUnicode = ADOBE_JAPAN1_UNICODE;
                }
            }
        }
        if (subtype === "Type0") {
            defaultWidth = 1000;
            if (cidDict) {
                const dwNode = (yield* resolve((yield* field(cidDict, "DW"))));
                if (dwNode?.kind === "number")
                    defaultWidth = dwNode.value;
                const wArr = (yield* resolveArray((yield* field(cidDict, "W")), true));
                if (wArr) {
                    const cursor = arrayCursor(wArr);
                    while (cursor.remaining) {
                        const first = (yield* resolve(yield* cursor.next(), true));
                        const second = (yield* resolve(yield* cursor.next(), true));
                        if (first?.kind === "number" && second?.kind === "array") {
                            const nested = arrayCursor(second);
                            for (let k = 0; nested.remaining; k++) {
                                const wItem = (yield* resolve(yield* nested.next()));
                                if (wItem?.kind === "number") {
                                    yield* setWidth(first.value + k, wItem.value);
                                }
                            }
                        }
                        else if (first?.kind === "number" && second?.kind === "number") {
                            const third = (yield* resolve(yield* cursor.next(), true));
                            if (third?.kind === "number") {
                                if (!Number.isSafeInteger(first.value) || !Number.isSafeInteger(second.value))
                                    throw new PdfError("E_LIMIT", "Unsafe PDF font width range");
                                yield* setWidth(first.value, third.value, second.value);
                            }
                        }
                    }
                }
            }
        }
        else {
            const firstCharNode = (yield* resolve((yield* field(fObj, "FirstChar"))));
            const widthsArr = (yield* resolveArray((yield* field(fObj, "Widths")), true));
            if (widthsArr) {
                // PDF.js extractWidths: explicit tables use MissingWidth, not a
                // standard-font width for characters omitted from the table.
                const descriptor = (yield* resolveDict((yield* field(fObj, "FontDescriptor")), true));
                const missingWidth = descriptor ? (yield* resolve((yield* field(descriptor, "MissingWidth")))) : undefined;
                defaultWidth = (missingWidth?.kind === "number" ? missingWidth.value : 0) * type3Scale1000;
                const firstChar = firstCharNode?.kind === "number" ? firstCharNode.value : 0;
                const cursor = arrayCursor(widthsArr);
                for (let k = 0; cursor.remaining; k++) {
                    const wItem = (yield* resolve(yield* cursor.next()));
                    if (wItem?.kind === "number") {
                        yield* setWidth(firstChar + k, wItem.value * type3Scale1000);
                        if (subtype === "Type3" && wItem.value > 0) {
                            const name = yield* glyphName(firstChar + k);
                            const letter = name?.length === 1 && ((name >= "A" && name <= "Z") || (name >= "a" && name <= "z"));
                            const priority = name === "m" ? 3 : letter ? 2 : name ? 1 : 0;
                            if (priority > type3WidthPriority) {
                                type3WidthPriority = priority;
                                type3TextScale = (wItem.value * textMatrixX) / (priority === 3 ? 0.6 : 0.5);
                            }
                        }
                    }
                }
            }
            else {
                const stdMetrics = STANDARD_14_FONTS[normalizeStandard14FontName(baseFont)];
                defaultWidth = stdMetrics.defaultWidth;
                if(widths instanceof StoredFontWidths) widths.setDefaults(stdMetrics.widthsByCode);
                else for (const [codeStr, wVal] of Object.entries(stdMetrics.widthsByCode)) {
                    yield* setWidth(Number(codeStr), wVal);
                }
            }
        }
        let embeddedCff: EmbeddedCffFont | StoredCffFont | undefined;
        let storedTrueType: StoredTrueTypeFont | undefined;
        let embeddedTrueType: ParsedTrueTypeFont | undefined;
        let simpleToGid: Map<number, number> | undefined;
        const fDescDirect = (yield* resolveDict((yield* field(fObj, "FontDescriptor")), true));
        const fDesc = fDescDirect ?? (cidDict ? yield* resolveDict(yield* field(cidDict, "FontDescriptor"), true) : undefined);
        const metrics = STANDARD_14_FONTS[normalizeStandard14FontName(baseFont)];
        const ascent = fDesc ? yield* resolve(yield* field(fDesc, "Ascent")) : undefined;
        const descent = fDesc ? yield* resolve(yield* field(fDesc, "Descent")) : undefined;
        const fontBox = yield* resolveArray(yield* field(subtype === "Type3" ? fObj : fDesc ?? fObj, "FontBBox"), true);
        let bboxTop = metrics.bbox[3] / 1000, bboxBottom = metrics.bbox[1] / 1000;
        if (fontBox) {
            const cursor = arrayCursor(fontBox);
            for (let i = 0; i < 4 && cursor.remaining; i++) {
                const value = yield* resolve(yield* cursor.next());
                if (value?.kind === "number") {
                    if (i === 1) bboxBottom = value.value * (subtype === "Type3" ? textMatrixY : 0.001);
                    if (i === 3) bboxTop = value.value * (subtype === "Type3" ? textMatrixY : 0.001);
                }
            }
        }
        let cidToGid: Uint16Array | undefined;
        let storedCidToGid: StoredCidMap | undefined;
        const cidMap = cidDict ? (yield* resolve((yield* field(cidDict, "CIDToGIDMap")))) : undefined;
        if (cidMap?.kind === "stream") {
            // PDF.js readCidToGidMap reads big-endian pairs; a trailing high byte
            // gets a zero low byte. Retain explicit zero entries and stream extent.
            const bytes = yield {kind:"decode",stream:cidMap,purpose:"cid-map"};
            if(bytes && "byteLength" in bytes && "storage" in bytes)storedCidToGid=bytes;
            else if(bytes instanceof Uint8Array){
            allocation.admit(Math.ceil(bytes.length / 2) * 2);
            cidToGid = new Uint16Array(Math.ceil(bytes.length / 2));
            for (let i = 0; i < bytes.length; i += 2)
                cidToGid[i / 2] = (bytes[i]! << 8) | (bytes[i + 1] ?? 0);
            }else throw new TypeError("Font decoder did not return CID map bytes");
        }
        if (fDesc) {
            const type1Program = (yield* resolve((yield* field(fDesc, "FontFile"))));
            const program = (yield* resolve((yield* field(fDesc, "FontFile2")))) ?? (yield* resolve((yield* field(fDesc, "FontFile3")))) ?? type1Program;
            if (program?.kind === "stream") {
                const programType = (yield* resolve((yield* field(program.dict, "Subtype"))));
                if (program === type1Program) {
                    const length1 = (yield* resolve((yield* field(program.dict, "Length1"))));
                    const length2 = (yield* resolve((yield* field(program.dict, "Length2"))));
                    const flags = (yield* resolve((yield* field(fDesc, "Flags"))));
                    const type1Properties: Type1Properties = {
                        length1: length1?.kind === "number" ? length1.value : 0,
                        length2: length2?.kind === "number" ? length2.value : 0,
                        flags: flags?.kind === "number" ? flags.value : 0,
                        fontMatrix: [0.001, 0, 0, 0.001, 0, 0], bbox: [0, 0, 0, 0],
                        baseEncodingName: baseEncoding?.kind === "name" ? baseEncoding.decoded : undefined,
                        differences: glyphNames, overridableEncoding: true, widths: widths instanceof FontWidths ? widths.createType1View() : {},
                        composite: subtype === "Type0", cMap: { charCodeOf: (cid: number) => cid },
                    };
                    const decoded=yield {kind:"decode",stream:program,purpose:"type1",type1Properties,...(storedEncoding?{storedEncoding}:{})};
                    if(decoded && "storedCff" in decoded)embeddedCff=decoded;
                    else if(decoded instanceof Uint8Array)embeddedCff=parseEmbeddedType1Font(decoded,type1Properties,allocationOptions);
                    else throw new TypeError("Font decoder did not return a Type1 font");
                }
                else if (programType?.kind === "name" && (programType.decoded === "Type1C" || programType.decoded === "CIDFontType0C")) {
                    const encodingName=baseEncoding?.kind === "name" ? baseEncoding.decoded : undefined;
                    const decoded=yield {kind:"decode",stream:program,purpose:"cff",composite:subtype==="Type0",encodingName,differences:glyphNames,...(storedEncoding?{storedEncoding}:{})};
                    if(decoded && "storedCff" in decoded)embeddedCff=decoded;
                    else if(decoded instanceof Uint8Array)embeddedCff=parseEmbeddedCffFont(decoded,encodingName,glyphNames,{...allocationOptions,composite:subtype==="Type0"});
                    else throw new TypeError("Font decoder did not return a CFF font");
                }
                else {
                    const decoded = yield {kind:"decode",stream:program,purpose:"truetype"};
                    if(decoded && "getGlyphId" in decoded) storedTrueType=decoded;
                    else if(decoded instanceof Uint8Array) embeddedTrueType=parseTrueTypeFont(decoded,allocationOptions);
                    else throw new TypeError("Font decoder did not return a TrueType font");
                    const trueType = storedTrueType ?? embeddedTrueType;
                    if (subtype !== "Type0" && trueType?.isMacRomanCmap) {
                        // Macintosh cmaps index encoded bytes, not ToUnicode labels.
                        // Symbolic subsets retain their private codes; explicit simple
                        // encodings select nonsymbolic glyphs by Macintosh glyph name.
                        const flags = yield* resolve(yield* field(fDesc, "Flags"));
                        const symbolic = flags?.kind === "number" && (flags.value & 4) !== 0;
                        const macEncoding = getEncoding("MacRomanEncoding")!;
                        simpleToGid = new Map();
                        for (let code = 0; code < 256; code++) {
                            const name = symbolic ? undefined : (yield* glyphName(code)) ?? encoding?.[code];
                            const mapped = name === undefined ? code : macEncoding.indexOf(name);
                            let gid: number;
                            if (storedTrueType) {
                                const result = yield { kind: "truetype-map", font: storedTrueType, code: mapped };
                                if (!result || !("kind" in result) || result.kind !== "number") throw new TypeError("Expected TrueType glyph ID");
                                gid = result.value;
                            } else gid = embeddedTrueType!.getGlyphId(mapped);
                            if (gid > 0) simpleToGid.set(code, gid);
                        }
                    }
                    if(storedTrueType && subtype!=="Type0" && (storedTrueType.isSymbolicCmap || !storedTrueType.hasCmap)) {
                        simpleToGid=new Map();
                        const encoding=baseEncoding?.kind==="name"?getEncoding(baseEncoding.decoded):undefined;
                        for(let code=0;code<256;code++) {
                            let result:FontResolutionResult;
                            if(storedTrueType.isSymbolicCmap) {
                                result=yield {kind:"truetype-map",font:storedTrueType,code:0xf000+code};
                                if(result && "kind" in result && result.kind==="number" && result.value===0)result=yield {kind:"truetype-map",font:storedTrueType,code};
                            } else {
                                const name=(yield* glyphName(code))||encoding?.[code];if(!name)continue;
                                result=yield {kind:"truetype-map",font:storedTrueType,name};
                            }
                            if(!result || !("kind" in result) || result.kind!=="number")throw new TypeError("Expected TrueType glyph ID");
                            if(result.value>0)simpleToGid.set(code,result.value);
                        }
                    }
                    if (subtype !== "Type0" && embeddedTrueType?.isSymbolicCmap) {
                        // PDF.js maps Windows Symbol (3,0) entries by encoded byte,
                        // clearing the high byte only for the special F000–F0FF range.
                        simpleToGid = new Map();
                        for (let code = 0; code < 256; code++) {
                            const gid = embeddedTrueType.getGlyphId(0xf000 + code) || embeddedTrueType.getGlyphId(code);
                            if (gid > 0)
                                simpleToGid.set(code, gid);
                        }
                    }
                    else if (subtype !== "Type0" && embeddedTrueType && !embeddedTrueType.hasCmap) {
                        // PDF.js recovers missing mappings from BaseEncoding/Differences
                        // and post names. ToUnicode describes text, not glyph selection.
                        simpleToGid = new Map();
                        const encoding = baseEncoding?.kind === "name" ? getEncoding(baseEncoding.decoded) : undefined;
                        for (let code = 0; code < 256; code++) {
                            const name = (yield* glyphName(code)) || encoding?.[code];
                            const gid = name ? embeddedTrueType.glyphNames.indexOf(name) : -1;
                            if (gid > 0)
                                simpleToGid.set(code, gid);
                        }
                    }
                }
                for (const [code, unicode] of embeddedCff?.unicodeByCode ?? []) {
                    if (!differences.has(code))
                        differences.set(code, unicode);
                }
            }
        }
        if (vertical) {
            let originY = 880, advance = -1000;
            const defaults = cidDict ? yield* resolveArray(yield* field(cidDict, "DW2"), true) : undefined;
            if (defaults) {
                const cursor = arrayCursor(defaults);
                const y = yield* resolve(yield* cursor.next()), w = yield* resolve(yield* cursor.next());
                if (y?.kind === "number") originY = y.value;
                if (w?.kind === "number") advance = w.value;
            }
            verticalMetrics = { originY, advance };
            const entries = cidDict ? yield* resolveArray(yield* field(cidDict, "W2"), true) : undefined;
            if (entries) {
                const tables = [0, 1, 2].map(() => options.resourceStorage
                    ? new StoredFontWidths(options.resourceStorage, {...allocationOptions, ...(options.signal ? {signal: options.signal} : {})})
                    : new FontWidths(allocation)) as [FontWidths | StoredFontWidths, FontWidths | StoredFontWidths, FontWidths | StoredFontWidths];
                const cursor = arrayCursor(entries);
                while (cursor.remaining) {
                    const first = yield* resolve(yield* cursor.next()), second = yield* resolve(yield* cursor.next(), true);
                    if (first?.kind !== "number") continue;
                    if (second?.kind === "array") {
                        const nested = arrayCursor(second);
                        for (let code = first.value; nested.remaining; code++) {
                            for (let i = 0; i < 3; i++) {
                                const value = yield* resolve(yield* nested.next());
                                if (value?.kind === "number") yield* setWidth(code, value.value, code, tables[i]!);
                            }
                        }
                    } else if (second?.kind === "number") {
                        if (!Number.isSafeInteger(first.value) || !Number.isSafeInteger(second.value))
                            throw new PdfError("E_LIMIT", "Unsafe PDF vertical font width range");
                        for (let i = 0; i < 3; i++) {
                            const value = yield* resolve(yield* cursor.next());
                            if (value?.kind === "number") yield* setWidth(first.value, value.value, second.value, tables[i]!);
                        }
                    }
                }
                verticalMetrics = { originY, advance, widths: tables };
            }
        }
        const standardOutlines = !embeddedTrueType && !storedTrueType && !embeddedCff && subtype !== "Type3" ? getStandardFontOutlines(baseFont, options.onAllocation ? allocationOptions : {}) : undefined;
        const usesBuiltInEncoding = subtype === "Type1" || subtype === "MMType1" ||
            baseFont === "Symbol" || baseFont === "ZapfDingbats";
        for (const [code, unicode] of usesBuiltInEncoding ? standardOutlines?.defaultUnicode ?? [] : []) {
            if (!differences.has(code))
                differences.set(code, unicode);
        }
        if (standardOutlines && usesBuiltInEncoding && !(yield* field(fObj, "Widths"))) {
            const metrics = getMetrics()[normalizeStandard14FontName(baseFont)]!;
            const byGlyph = typeof metrics === "number" ? undefined : metrics();
            const widthEncoding = encoding ?? standardOutlines.encoding;
            for (let code = 0; code < widthEncoding.length; code++) {
                const name = (yield* glyphName(code)) ?? widthEncoding[code]!;
                const width = typeof metrics === "number" ? metrics : byGlyph?.[name];
                yield* setWidth(code, width ?? 0);
            }
        }
        let type3HtmlScale = 1;
        if (subtype === "Type3") {
            // HTML uses the font box first; TextOutputDev's generic-letter
            // estimate is only suitable for plain-text extraction.
            const box = yield* resolveArray(yield* field(fObj, "FontBBox"), true);
            let bottom = 0, top = 0;
            if (box) {
                const cursor = arrayCursor(box);
                for (let i = 0; i < 4 && cursor.remaining; i++) {
                    const value = yield* resolve(yield* cursor.next());
                    if (value?.kind === "number") {
                        if (i === 1) bottom = value.value;
                        if (i === 3) top = value.value;
                    }
                }
            }
            const height = (top - bottom) * textMatrixY;
            type3HtmlScale = height > 0 ? height
                : (type3WidthPriority === 3 ? type3TextScale : 1) * (textMatrixX ? Math.abs(textMatrixY / textMatrixX) : 1);
        }
        fonts.set(fName, {
            name: fName,
            baseFont,
            subtype,
            isTwoByteCid,
            cmap,
            cidUnicode,
            isUnicodeEncoding,
            hasIdentityToUnicode,
            encodingCMap,
            storedCMap,
            storedEncodingCMap,
            differences,
            glyphNames,
            widths,
            defaultWidth,
            ...(verticalMetrics ? { verticalMetrics } : {}),
            ascent: ascent?.kind === "number" && ascent.value !== 0 ? Math.abs(ascent.value) / 1000 : subtype === "Type3" ? 0.95 : metrics.ascender / 1000,
            descent: descent?.kind === "number" && descent.value !== 0 ? -Math.abs(descent.value) / 1000 : subtype === "Type3" ? -0.35 : metrics.descender / 1000,
            bboxTop,
            bboxBottom,
            fontMatrix,
            ...(subtype === "Type3" ? { type3HtmlScale, type3TextScale: type3TextScale * (textMatrixX ? Math.abs(textMatrixY / textMatrixX) : 1), type3WidthScale: type3Scale1000 ? textMatrixX * 1000 / type3Scale1000 : 1 } : {}),
            charProcs,
            fontResources,
            embeddedTrueType,
            storedTrueType,
            cidToGid,
            storedCidToGid,
            ...(storedEncoding?{storedEncoding}:{}),
            simpleToGid,
            embeddedCff,
            standardOutlines,
        });
    }
    }
    return fonts;
}

export function resolvePageFonts(doc: ParsedCosDocument | undefined, resourcesDict: PdfCosDict | undefined, selectedName?: string): Map<string, ResolvedPageFont> {
  if (!doc) return new Map();
  const steps = resolvePageFontsSteps(doc.rootRef, resourcesDict, selectedName);
  let step = steps.next();
  while (!step.done) {
    let value: FontResolutionResult;
    try { if(step.value.kind==="dictionary-value" || step.value.kind==="dictionary-entry" || step.value.kind==="font-encoding" || step.value.kind==="font-label" || step.value.kind==="array-item" || step.value.kind==="truetype-map" || step.value.kind==="font-width-set")throw new TypeError("Stored font requires asynchronous evaluation"); value = step.value.kind === "resolve" ? doc.resolve(step.value.node) : doc.decodeStream(step.value.stream); }
    catch (error) { step = steps.throw(error); continue; }
    step = steps.next(value);
  }
  return step.value;
}
