import { transformPathSegment, transformPoint } from "./path-transform.js";
export { transformPathSegment, transformPoint } from "./path-transform.js";
import type { PdfResourceRequest } from "./stored-dictionary.js";
import type { StoredTrueTypeFont } from "../fonts/stored-truetype.js";
import type {StoredCMap} from "../fonts/stored-cmap.js";
import { sampledVertices } from "./sampled-vertices.js";
import { StoredMetadataStack } from "./stored-record.js";
import { StoredOperationsWriter } from "./stored-operations.js";
import { StoredPathWriter } from "./stored-path.js";
import { annotationNameDestinationSteps, annotationPageNumberSteps, extractPageAnnotationSteps, type PdfAnnotationFrame } from "./annotations.js";
import { resolvePageFonts, type ResolvedPageFont } from "../fonts/resolve.js";
import { PSStackBasedInterpreter, PostScriptTypeError, buildPostScriptJsFunction, DeviceCmykCS, MeshShading, Stream } from "../vendor/pdfjs-fonts.mjs";
import { decodeInlineImageNodeToRgba, decodeXObjectImageToRgba } from "../extract/images.js";
import {
  decodePdfString,
  cosNumber,
  dictGet,
  type PdfClipPath,
  type PdfStoredClipPaths,
  type PdfStoredBytes,
  type PdfPixelStorage,
  type PdfContentNode,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosStream,
  type PdfCosString,
  type PdfDisplayList,
  type PdfEvaluatedImage,
  type PdfEvaluatedPath,
  type PdfLinkAnnotation,
  type PdfPathSegment,
  type PdfStoredPath,
  type PdfPlacedGlyph,
  type PdfPaintOperation,
  type PdfRgbColor,
  type PdfRect,
  type PdfSoftMask,
} from "../ast.js";
import type { ParsedCosDocument } from "../cos/parser.js";
import { PdfError } from "../errors.js";
import { bytesToString } from "../bytes.js";
import { decodeFontCharacters } from "../fonts/decode.js";
import { parseContentEvents, type PdfContentEvent, type PdfContentRange } from "./parser.js";
import { createIccColorTransform, createDeviceColorTransform, createIccOutputTransform, type PdfColorProfiles } from "./icc-color.js";
import { createCalibratedColorSpace } from "./calibrated-color.js";
import {
  decodeWinAnsiByte,
  normalizeStandard14FontName,
  STANDARD_14_FONTS,
} from "../fonts/standard14.js";

type Matrix6 = [number, number, number, number, number, number];
const cmykColorSpace = new DeviceCmykCS();

export function multiplyMatrices(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

interface GraphicsState {
  ctm: Matrix6;
  initialCtm: Matrix6;
  strokeColor: PdfRgbColor;
  fillColor: PdfRgbColor;
  strokeOverprint: boolean;
  fillOverprint: boolean;
  overprintMode: number;
  strokeNonmarking: boolean;
  fillNonmarking: boolean;
  strokeAlpha: number;
  fillAlpha: number;
  transferMaps?: readonly Uint8Array[] | undefined;
  strokeWidth: number;
  lineCap: 0 | 1 | 2;
  lineJoin: 0 | 1 | 2;
  miterLimit: number;
  fontName: string;
  fontOverride?: PdfCosDict | undefined;
  fontSize: number;
  charSpace: number;
  wordSpace: number;
  horizScale: number;
  leading: number;
  rise: number;
  textRenderMode: number;
  fillColorSpaceName: string;
  strokeColorSpaceName: string;
  clipPaths?: readonly PdfClipPath[];
  storedClipPaths?: PdfStoredClipPaths;
  clipImages?: readonly PdfEvaluatedImage[];
  softMask?: PdfSoftMask | undefined;
  clipRect?: [number, number, number, number] | undefined;
  dashArray?: readonly number[] | undefined;
  storedDash?: import("../ast.js").PdfStoredDash | undefined;
  dashPhase?: number | undefined;
  fillPatternName?: string | undefined;
  blendMode?: string | undefined;
}

const postScriptFunctions = new WeakMap<PdfCosStream, {
  source: string;
  domain: number[];
  range: number[];
  evaluate: ReturnType<typeof buildPostScriptJsFunction>;
}>();

export interface PdfFunctionSource {
  readonly size:number;
  readonly format?: "postscript";
  read(position:number,length:number,signal?:AbortSignal):Promise<Uint8Array>;
}
export interface PdfFunctionReadRequest {readonly source:PdfFunctionSource;readonly position:number;readonly length:number}

export function evalShadingFunctionToComponents(doc:ParsedCosDocument,fnNode:PdfCosNode|undefined,inputs:number|readonly number[]):number[]{
  const work=evalShadingFunctionSteps(doc,fnNode,inputs);
  const result=work.next();
  if(!result.done){work.return([]);throw new PdfError("E_CAPABILITY","Stored functions require an asynchronous driver");}
  return result.value;
}

export function* evalShadingFunctionSteps(
  doc: ParsedCosDocument,
  fnNode: import("../ast.js").PdfCosNode | undefined,
  inputs: number | readonly number[],
  sources?: WeakMap<PdfCosStream, PdfFunctionSource>
): Generator<PdfFunctionReadRequest, number[], Uint8Array> {
  const inArr = typeof inputs === "number" ? [inputs] : inputs;
  const t = inArr[0] ?? 0;
  if (!fnNode) return [t, t, t];
  const resolved = doc.resolve(fnNode);
  if (!resolved) return [t, t, t];
  if (resolved.kind === "array") {
    const out: number[] = [];
    for (const item of resolved.items) {
      out.push(...(yield* evalShadingFunctionSteps(doc, item, inArr, sources)));
    }
    return out;
  }
  const fnDict = resolved.kind === "stream" ? resolved.dict : resolved.kind === "dict" ? resolved : undefined;
  if (!fnDict) return [t, t, t];
  const ftNode = doc.resolve(dictGet(fnDict, "FunctionType"));
  const ft = ftNode?.kind === "number" ? ftNode.value : 2;
  const getNums = (key: string, fallback: number[]) => {
    const arr = doc.resolveArray(dictGet(fnDict, key));
    if (!arr) return fallback;
    return arr.items.map((it) => {
      const r = doc.resolve(it);
      return r?.kind === "number" ? r.value : 0;
    });
  };
  const dom = getNums("Domain", [0, 1]);
  const range = getNums("Range", []);
  const clampRange = (vals: number[]): number[] => {
    if (range.length < 2) return vals;
    return vals.map((v, idx) => {
      const rMin = range[idx * 2];
      const rMax = range[idx * 2 + 1];
      if (rMin !== undefined && rMax !== undefined) {
        return Math.max(rMin, Math.min(rMax, v));
      }
      return v;
    });
  };

  if (ft === 0 && resolved.kind === "stream") {
    const size = getNums("Size", [2]);
    const bpsNode = doc.resolve(dictGet(fnDict, "BitsPerSample"));
    const bps = bpsNode?.kind === "number" ? bpsNode.value : 8;
    const encode = getNums("Encode", []);
    const decode = getNums("Decode", range);
    const nOut = Math.max(1, Math.floor((decode.length || range.length || 6) / 2));
    const source = sources?.get(resolved);
    const streamBytes = source ? undefined : doc.decodeStream(resolved);
    const streamLength = source?.size ?? streamBytes!.length;
    const maxSample = 2 ** bps - 1;
    const readSample = function* (index: number): Generator<PdfFunctionReadRequest,number,Uint8Array> {
      const position = Math.floor(index * bps / 8);
      const selected = source ? yield {source,position,length:Math.max(0,Math.min(Math.ceil((index*bps%8+bps)/8),source.size-position))} : streamBytes!;
      let bitOffset = index * bps, remaining = bps, value = 0;
      while (remaining > 0) {
        const bitInByte = bitOffset % 8;
        const take = Math.min(remaining, 8 - bitInByte);
        const byte = selected[Math.floor(bitOffset / 8) - (source ? position : 0)] ?? 0;
        // Accumulate arithmetically: PDF permits unsigned 32-bit samples.
        value = value * 2 ** take + ((byte >> (8 - bitInByte - take)) & ((1 << take) - 1));
        bitOffset += take;
        remaining -= take;
      }
      return value / maxSample;
    };
    const out: number[] = [];
    for (let j = 0; j < nOut; j++) {
      let value = 0;
      for (const vertex of sampledVertices(size, dom, encode, inArr, streamLength * 8 / (nOut * bps))) value += (yield* readSample(vertex.index * nOut + j)) * vertex.weight;
      const dec0 = decode[j * 2] ?? 0;
      const dec1 = decode[j * 2 + 1] ?? 1;
      out.push(dec0 + value * (dec1 - dec0));
    }
    return clampRange(out);
  }

  if (ft === 4 && resolved.kind === "stream") {
    const clampedInputs = inArr.map((v, i) => {
      const d0 = dom[i * 2] ?? 0;
      const d1 = dom[i * 2 + 1] ?? 1;
      return Math.max(d0, Math.min(d1, v));
    });
    try {
      const stored=sources?.get(resolved);
      if(stored?.format==="postscript"){
        const machine=new PSStackBasedInterpreter();
        for(let i=0;i<dom.length>>1;i++)machine.push(clampedInputs[i]!, false);
        let position=0;
        while(position>=0){
          const bytes=yield {source:stored,position,length:32};
          const instruction=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
          const kind=instruction.getFloat64(0,true),next=instruction.getFloat64(8,true),value=instruction.getFloat64(16,true),target=instruction.getFloat64(24,true);
          if(kind===1||kind===5)machine.push(value,kind===1);
          else if(kind===2)machine.execute(value);
          position=kind===4||kind===3&&machine.pop()===0?target:next;
        }
        return machine.result(range);
      }
      const source = bytesToString(doc.decodeStream(resolved));
      let cached = postScriptFunctions.get(resolved);
      if (!cached || cached.source !== source ||
        cached.domain.length !== dom.length || cached.domain.some((value, index) => value !== dom[index]) ||
        cached.range.length !== range.length || cached.range.some((value, index) => value !== range[index])) {
        cached = { source, domain: dom, range, evaluate: buildPostScriptJsFunction(source, dom, range) };
        postScriptFunctions.set(resolved, cached);
      }
      const output: number[] = [];
      cached.evaluate(clampedInputs, 0, output, 0);
      return output;
    } catch (error) {
      if (!(error instanceof PostScriptTypeError)) throw error;
      doc.onWarning?.(error.message);
      return Array.from({length: range.length >> 1}, () => 0);
    }
  }

  if (ft === 3) {
    const fnsArr = doc.resolveArray(dictGet(fnDict, "Functions"));
    const bounds = getNums("Bounds", []);
    const encode = getNums("Encode", []);
    if (fnsArr && fnsArr.items.length > 0) {
      const input = Math.max(dom[0] ?? 0, Math.min(dom[1] ?? 1, t));
      let segIdx = 0;
      while (segIdx < bounds.length && input >= bounds[segIdx]!) segIdx++;
      segIdx = Math.min(fnsArr.items.length - 1, segIdx);
      const b0 = segIdx === 0 ? (dom[0] ?? 0) : bounds[segIdx - 1]!;
      const b1 = segIdx < bounds.length ? bounds[segIdx]! : (dom[1] ?? 1);
      const e0 = encode[segIdx * 2] ?? 0;
      const e1 = encode[segIdx * 2 + 1] ?? 1;
      const localT = b1 !== b0 ? e0 + ((input - b0) / (b1 - b0)) * (e1 - e0) : e0;
      return clampRange(yield* evalShadingFunctionSteps(doc, fnsArr.items[segIdx], localT, sources));
    }
  }
  const c0 = getNums("C0", [0]);
  const c1 = getNums("C1", [1]);
  const nNode = doc.resolve(dictGet(fnDict, "N"));
  const expN = nNode?.kind === "number" ? nNode.value : 1;
  const d0 = dom[0] ?? 0;
  const d1 = dom[1] ?? 1;
  // PDF.js constructInterpolated uses x ** N, not a normalized domain ratio.
  const w = Math.pow(Math.max(d0, Math.min(d1, t)), expN);
  const len = Math.max(c0.length, c1.length);
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const v0 = c0[i] ?? 0;
    const v1 = c1[i] ?? 1;
    out.push(v0 + w * (v1 - v0));
  }
  return clampRange(out);
}

function shadingComponentsToRgb(csName: string, comps: readonly number[]): [number, number, number] {
  if (csName === "DeviceGray" || csName === "G" || comps.length === 1) {
    const v = comps[0] ?? 0;
    return [v, v, v];
  }
  if (csName === "DeviceCMYK" || csName === "CMYK" || comps.length >= 4) {
    const rgb = cmykColorSpace.getRgb([comps[0] ?? 0, comps[1] ?? 0, comps[2] ?? 0, comps[3] ?? 0], 0);
    return [rgb[0]! / 255, rgb[1]! / 255, rgb[2]! / 255];
  }
  return [comps[0] ?? 0, comps[1] ?? 0, comps[2] ?? 0];
}

function kClamp(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export type PdfColorRequest = { readonly kind: "profiles" } | { readonly kind: "output-intents" } | PdfResourceRequest | { readonly kind: "resolve"; readonly node: PdfCosNode | undefined; readonly storeRootDictionary?: boolean }
  | { readonly kind: "decode"; readonly stream: PdfCosStream; readonly start: number; readonly length: number }
  | { readonly kind: "calibrated"; readonly family: "CalGray" | "CalRGB" | "Lab"; readonly parameters: PdfCosNode | undefined }
  | { readonly kind: "function"; readonly node: PdfCosNode | undefined; readonly components: readonly number[] };
type ColorWork<T> = Generator<PdfColorRequest, T, unknown>;

function resolveColorNode(node: PdfCosNode | undefined): ColorWork<PdfCosNode | undefined>;
function resolveColorNode<K extends PdfCosNode["kind"]>(node: PdfCosNode | undefined, kind: K): ColorWork<Extract<PdfCosNode, { kind: K }> | undefined>;
function* resolveColorNode(node: PdfCosNode | undefined, kind?: PdfCosNode["kind"]): ColorWork<PdfCosNode | undefined> {
  const value = (yield { kind: "resolve", node }) as PdfCosNode | undefined;
  if (kind === "dict" && value?.kind === "stream") return value.dict;
  return kind && value?.kind !== kind ? undefined : value;
}

export type PdfMaskParameterRequest = PdfColorRequest | { readonly kind: "numeric-array"; readonly node: PdfCosNode | undefined; readonly owner: PdfCosDict; readonly count: number } | {readonly kind:"dictionary-value";readonly dict:PdfCosDict;readonly key:string;readonly preserveDeferred?:boolean} | { readonly kind: "transfer"; readonly node: PdfCosNode };

function runColorProgram<T>(doc:ParsedCosDocument|undefined,program:Generator<PdfMaskParameterRequest,T,unknown>):T{
  const work=runColorProgramSteps(doc,program),result=work.next();
  if(!result.done){work.return(undefined as never);throw new PdfError("E_CAPABILITY","Stored functions require an asynchronous driver");}
  return result.value;
}

function* runColorProgramSteps<T>(doc: ParsedCosDocument | undefined, work: Generator<PdfMaskParameterRequest, T, unknown>, sources?:WeakMap<PdfCosStream,PdfFunctionSource>): Generator<PdfFunctionReadRequest,T,Uint8Array> {
  try {
    let step = work.next();
    while (!step.done) {
      const request = step.value;
      if (request.kind === "profiles") step = work.next(doc?.colorProfiles);
      else if (request.kind === "output-intents") {
        const catalog = doc?.resolveDict(doc.rootRef);
        step = work.next(catalog ? dictGet(catalog, "OutputIntents") : undefined);
      }
      else if (request.kind === "dictionary-value") step = work.next(dictGet(request.dict, request.key));
      else if (request.kind === "numeric-array") {
        const array = doc?.resolveArray(request.node);
        step = work.next(array?.items.slice(0, request.count).map(item => { const value = doc?.resolve(item); return value?.kind === "number" ? value.value : 0; }));
      }
      else if (request.kind === "resolve") step = work.next(doc?.resolve(request.node));
      else if (request.kind === "resource") {
        const map = doc?.resolveDict(dictGet(request.resources, request.category));
        step = work.next(map ? dictGet(map, request.name) : undefined);
      } else {
        if (!doc) throw new PdfError("E_CAPABILITY", "PDF resource color requires a source driver");
        if (request.kind === "decode") {
          let bytes: Uint8Array;
          try { bytes = doc.decodeStream(request.stream); }
          catch (error) { step = work.throw(error); continue; }
          step = work.next(Number.isSafeInteger(request.start) && request.start >= 0 ? bytes.subarray(request.start, request.start + request.length) : new Uint8Array());
        }
        else if (request.kind === "calibrated") step = work.next(createCalibratedColorSpace(doc, request.family, request.parameters));
        else if (request.kind === "transfer") step = work.next(yield* evaluateMaskTransferSteps(doc, request.node, sources));
        else step = work.next(yield* evalShadingFunctionSteps(doc, request.node, request.components, sources));
      }
    }
    return step.value;
  } finally { work.return(undefined as never); }
}

export function* colorComponentCountSteps(
  hasDocument: boolean,
  csNode: import("../ast.js").PdfCosNode | undefined,
  activeResources?: PdfCosDict,
  depth = 0
): ColorWork<number> {
  if (!csNode || depth > 4) return 3;
  const resolved = hasDocument ? (yield* resolveColorNode(csNode)) : csNode;
  if (!resolved) return 3;
  if (resolved.kind === "name") {
    const name = resolved.decoded;
    if (name === "DeviceGray" || name === "G" || name === "CalGray") return 1;
    if (name === "DeviceCMYK" || name === "CMYK") return 4;
    if (name === "DeviceRGB" || name === "RGB" || name === "CalRGB" || name === "Lab") return 3;
    if (hasDocument && activeResources) {
      const mapped = (yield {kind:"resource",resources:activeResources,category:"ColorSpace",name}) as PdfCosNode | undefined;
      if (mapped) return yield* colorComponentCountSteps(hasDocument, mapped, activeResources, depth + 1);
    }
    return 3;
  }
  if (resolved.kind === "array" && resolved.items.length > 0) {
    const familyNode = hasDocument ? (yield* resolveColorNode(resolved.items[0])) : resolved.items[0];
    const family = familyNode?.kind === "name" ? familyNode.decoded : "";
    if (family === "CalGray" || family === "Indexed" || family === "Separation") return 1;
    if (family === "CalRGB" || family === "Lab") return 3;
    if (family === "DeviceN") {
      const namesArr = hasDocument && resolved.items[1] ? (yield* resolveColorNode(resolved.items[1], "array")) : undefined;
      return namesArr ? Math.max(1, namesArr.items.length) : 1;
    }
    if (family === "ICCBased" && hasDocument && resolved.items[1]) {
      const iccStream = (yield* resolveColorNode(resolved.items[1]));
      const iccDict = iccStream?.kind === "stream" ? iccStream.dict : iccStream?.kind === "dict" ? iccStream : undefined;
      const nNode = iccDict ? (yield* resolveColorNode(dictGet(iccDict, "N"))) : undefined;
      if (nNode?.kind === "number" && (nNode.value === 1 || nNode.value === 3 || nNode.value === 4)) {
        return nNode.value;
      }
    }
  }
  return 3;
}

const iccTransforms = new WeakMap<PdfCosStream, { output: PdfCosStream | undefined; display?: Uint8Array | undefined; transform: ReturnType<typeof createIccColorTransform> }>();

function* outputIntentProfileSteps(): ColorWork<PdfCosStream | undefined> {
  const intents = yield* resolveColorNode((yield { kind: "output-intents" }) as PdfCosNode | undefined, "array");
  for (const item of intents?.items ?? []) {
    const intent = yield* resolveColorNode(item, "dict");
    const subtype = intent && (yield* resolveColorNode(dictGet(intent, "S")));
    if (subtype?.kind !== "name" || !["GTS_PDFA1", "GTS_PDFX", "ISO_PDFE1"].includes(subtype.decoded)) continue;
    const profile = yield* resolveColorNode(dictGet(intent!, "DestOutputProfile"));
    if (profile?.kind === "stream") return profile;
  }
}

export function* convertContentColorSteps(
  hasDocument: boolean,
  csNode: import("../ast.js").PdfCosNode | undefined,
  csNameFallback: string,
  comps: readonly number[],
  activeResources?: PdfCosDict,
  depth = 0
): ColorWork<[number, number, number]> {
  if (depth > 5) return shadingComponentsToRgb(csNameFallback, comps);
  const profiles = (yield { kind: "profiles" }) as PdfColorProfiles | undefined;
  let resolved = csNode && hasDocument ? (yield* resolveColorNode(csNode)) : csNode;
  if ((!resolved || resolved.kind === "name") && hasDocument && activeResources) {
    const lookupName = resolved?.kind === "name" ? resolved.decoded : csNameFallback;
    if (
      lookupName &&
      lookupName !== "DeviceRGB" &&
      lookupName !== "RGB" &&
      lookupName !== "DeviceGray" &&
      lookupName !== "G" &&
      lookupName !== "DeviceCMYK" &&
      lookupName !== "CMYK"
    ) {
      const mapped = (yield {kind:"resource",resources:activeResources,category:"ColorSpace",name:lookupName}) as PdfCosNode | undefined;
      if (mapped) {
        resolved = (yield* resolveColorNode(mapped));
      }
    }
  }
  if (!resolved || resolved.kind === "name") {
    const name = resolved?.kind === "name" ? resolved.decoded : csNameFallback;
    const transform = createDeviceColorTransform(name, profiles);
    if (transform) return transform(comps);
    const rgb = shadingComponentsToRgb(name, comps);
    return profiles?.display ? createIccOutputTransform(profiles.display)?.(rgb) ?? rgb : rgb;
  }
  if (resolved.kind === "array" && resolved.items.length > 0 && hasDocument) {
    const familyNode = (yield* resolveColorNode(resolved.items[0]));
    const family = familyNode?.kind === "name" ? familyNode.decoded : "";
    if (family === "CalGray" || family === "CalRGB" || family === "Lab") {
      const colorSpace = ((yield { kind: "calibrated", family, parameters: resolved.items[1] }) as ReturnType<typeof createCalibratedColorSpace>);
      const rgb = colorSpace.getRgb(comps, 0);
      return [rgb[0]! / 255, rgb[1]! / 255, rgb[2]! / 255];
    }
    if (family === "ICCBased" && resolved.items[1]) {
      const iccNode = (yield* resolveColorNode(resolved.items[1]));
      const iccDict = iccNode?.kind === "stream" ? iccNode.dict : iccNode?.kind === "dict" ? iccNode : undefined;
      if (iccNode?.kind === "stream") {
        const output = profiles?.display ? undefined : yield* outputIntentProfileSteps();
        const cached = iccTransforms.get(iccNode);
        if (!cached || cached.output !== output || cached.display !== profiles?.display) {
          let transform: ReturnType<typeof createIccColorTransform>;
          try {
            const bytes = (yield { kind: "decode", stream: iccNode, start: 0, length: Infinity }) as Uint8Array;
            let outputBytes: Uint8Array | undefined;
            if (output) {
              try { outputBytes = (yield { kind: "decode", stream: output, start: 0, length: Infinity }) as Uint8Array; }
              catch (error) {
                if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
              }
            }
            transform = createIccColorTransform(bytes, profiles?.display ?? outputBytes);
          } catch (error) {
            if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
          }
          iccTransforms.set(iccNode, { output, display: profiles?.display, transform });
        }
        const transform = iccTransforms.get(iccNode)?.transform;
        if (transform) return transform(comps);
      }
      const altNode = iccDict ? dictGet(iccDict, "Alternate") : undefined;
      if (altNode) {
        return yield* convertContentColorSteps(hasDocument, altNode, "DeviceRGB", comps, activeResources, depth + 1);
      }
      const nNode = iccDict ? (yield* resolveColorNode(dictGet(iccDict, "N"))) : undefined;
      const n = nNode?.kind === "number" ? nNode.value : comps.length;
      if (n === 1) return shadingComponentsToRgb("DeviceGray", comps);
      if (n === 4) return shadingComponentsToRgb("DeviceCMYK", comps);
      return shadingComponentsToRgb("DeviceRGB", comps);
    }
    if ((family === "Separation" || family === "DeviceN") && resolved.items.length >= 4) {
      const altSpaceNode = resolved.items[2];
      const tintFnNode = resolved.items[3];
      const altComps = ((yield { kind: "function", node: tintFnNode, components: comps }) as number[]);
      return yield* convertContentColorSteps(hasDocument, altSpaceNode, "DeviceRGB", altComps, activeResources, depth + 1);
    }
    if (family === "Indexed" && resolved.items.length >= 4) {
      const baseSpaceNode = resolved.items[1];
      const hivalNode = (yield* resolveColorNode(resolved.items[2]));
      const hival = hivalNode?.kind === "number" ? Math.max(0, Math.floor(hivalNode.value)) : 255;
      const lookupNode = (yield* resolveColorNode(resolved.items[3]));
      if (lookupNode?.kind !== "stream" && lookupNode?.kind !== "string") return shadingComponentsToRgb(csNameFallback, comps);
      const nBase = yield* colorComponentCountSteps(hasDocument, baseSpaceNode, activeResources, depth + 1);
      const idx = Math.max(0, Math.min(hival, Math.round(comps[0] ?? 0)));
      const offset = idx * nBase;
      let lookupBytes: Uint8Array | undefined;
      if (lookupNode?.kind === "stream") {
        lookupBytes = ((yield { kind: "decode", stream: lookupNode, start: offset, length: nBase }) as Uint8Array);
      } else if (lookupNode?.kind === "string") {
        lookupBytes = Number.isSafeInteger(offset) && offset >= 0 ? lookupNode.bytes.subarray(offset, offset + nBase) : new Uint8Array();
      }
      if (lookupBytes) {
        const baseResolved = baseSpaceNode ? (yield* resolveColorNode(baseSpaceNode)) : undefined;
        const baseFamilyNode =
          baseResolved?.kind === "array" && baseResolved.items[0] ? (yield* resolveColorNode(baseResolved.items[0])) : baseResolved;
        const baseFamily = baseFamilyNode?.kind === "name" ? baseFamilyNode.decoded : "";
        const baseComps: number[] = [];
        for (let c = 0; c < nBase; c++) {
          const byteVal = lookupBytes[c] ?? 0;
          if (baseFamily === "Lab") {
            if (c === 0) {
              baseComps.push((byteVal / 255) * 100);
            } else {
              const labDict =
                baseResolved?.kind === "array" && baseResolved.items[1]
                  ? (yield* resolveColorNode(baseResolved.items[1], "dict"))
                  : undefined;
              const rArr = labDict ? (yield* resolveColorNode(dictGet(labDict, "Range"), "array")) : undefined;
              const rMinNode = rArr && rArr.items[(c - 1) * 2] ? (yield* resolveColorNode(rArr.items[(c - 1) * 2])) : undefined;
              const rMaxNode =
                rArr && rArr.items[(c - 1) * 2 + 1] ? (yield* resolveColorNode(rArr.items[(c - 1) * 2 + 1])) : undefined;
              const rMin = rMinNode?.kind === "number" ? rMinNode.value : -100;
              const rMax = rMaxNode?.kind === "number" ? rMaxNode.value : 100;
              baseComps.push(rMin + (byteVal / 255) * (rMax - rMin));
            }
          } else {
            baseComps.push(byteVal / 255);
          }
        }
        return yield* convertContentColorSteps(hasDocument, baseSpaceNode, "DeviceRGB", baseComps, activeResources, depth + 1);
      }
    }
  }
  return shadingComponentsToRgb(csNameFallback, comps);
}

function renderMeshShadingToImage(
  doc: ParsedCosDocument,
  shDict: PdfCosDict,
  shStream: import("../ast.js").PdfCosStream,
  shType: number,
  effectiveCtm: Matrix6,
  targetBox: [number, number, number, number],
  fillAlpha: number,
  name: string,
  clipRect?: [number, number, number, number],
  blendMode?: string,
  onAllocation?: (bytes: number) => void
): PdfEvaluatedImage | undefined {
  const bytes = doc.decodeStream(shStream);
  if (bytes.length === 0) return undefined;
  const parameters = meshShadingParameters(doc, shDict);
  if (!parameters) return undefined;
  const mesh = new MeshShading(shType, new Stream(bytes), {...parameters.context, onAllocation}, parameters.verticesPerRow);
  const [, , positions, colors, vertexCount] = mesh.getIR();
  if (vertexCount === 0) return undefined;
  const raster = createMeshRaster(effectiveCtm, targetBox, fillAlpha, name, clipRect, blendMode, onAllocation);
  for (let vertex = 0; vertex < vertexCount; vertex += 3) raster.paint(positions, colors, vertex);
  return raster.image;
}

export function* meshShadingColorSteps(doc:ParsedCosDocument,dict:PdfCosDict,components:Float32Array,sources?:WeakMap<PdfCosStream,PdfFunctionSource>):Generator<PdfFunctionReadRequest,Uint8Array,Uint8Array>{
  const fnNode=dictGet(dict,"Function"),csNode=doc.resolve(dictGet(dict,"ColorSpace")),csName=csNode?.kind==="name"?csNode.decoded:"DeviceRGB";
  const params=Array.from(components),values=fnNode?yield* evalShadingFunctionSteps(doc,fnNode,params,sources):params;
  return new Uint8Array((yield* runColorProgramSteps(doc,convertContentColorSteps(Boolean(doc),csNode,csName,values),sources)).map(value=>Math.round(Math.max(0,Math.min(1,value))*255)));
}

export function meshShadingParameters(doc: ParsedCosDocument, shDict: PdfCosDict) {
  const bpcCoordNode = doc.resolve(dictGet(shDict, "BitsPerCoordinate"));
  const bpcCompNode = doc.resolve(dictGet(shDict, "BitsPerComponent"));
  const bpcFlagNode = doc.resolve(dictGet(shDict, "BitsPerFlag"));
  const vPerRowNode = doc.resolve(dictGet(shDict, "VerticesPerRow"));
  const bpcCoord = bpcCoordNode?.kind === "number" ? bpcCoordNode.value : 16;
  const bpcComp = bpcCompNode?.kind === "number" ? bpcCompNode.value : 8;
  const bpcFlag = bpcFlagNode?.kind === "number" ? bpcFlagNode.value : 8;
  const vPerRow = vPerRowNode?.kind === "number" ? Math.max(2, Math.floor(vPerRowNode.value)) : 2;
  const decodeArrNode = doc.resolveArray(dictGet(shDict, "Decode"));
  if (!decodeArrNode || decodeArrNode.items.length < 6) return undefined;
  const decodeNums = decodeArrNode.items.map(it => {
    const r = doc.resolve(it);
    return r?.kind === "number" ? r.value : 0;
  });
  const fnNode = dictGet(shDict, "Function");
  const csNode = doc.resolve(dictGet(shDict, "ColorSpace"));
  const numComps = fnNode ? 1 : runColorProgram(doc, colorComponentCountSteps(Boolean(doc), csNode));
  return { verticesPerRow: vPerRow, context: {
    bitsPerCoordinate: bpcCoord, bitsPerComponent: bpcComp, bitsPerFlag: bpcFlag,
    decode: decodeNums, numComps, colorFn: null,
    colorSpace: {
      numComps,
      getRgb(components: Float32Array) {
        const work=meshShadingColorSteps(doc,shDict,components),result=work.next();
        if(!result.done){work.return(new Uint8Array());throw new PdfError("E_CAPABILITY","Stored mesh colors require an asynchronous driver");}
        return result.value;
      },
    },
  } };

}

/** Fixed shading surface; both retained and buffered meshes share triangle rasterization. */
export function createMeshRaster(effectiveCtm: Matrix6, targetBox: [number, number, number, number], fillAlpha: number,
  name: string, clipRect?: [number, number, number, number], blendMode?: string, onAllocation?: (bytes: number) => void) {
  const [bx0, by0, bx1, by1] = targetBox;
  const boxW = Math.max(1, bx1 - bx0);
  const boxH = Math.max(1, by1 - by0);
  const imgW = Math.max(1, Math.min(256, Math.ceil(boxW)));
  const imgH = Math.max(1, Math.min(256, Math.ceil(boxH)));
  onAllocation?.(imgW * imgH * 4);
  const rgba = new Uint8Array(imgW * imgH * 4);
  const a8 = Math.round(fillAlpha * 255);

  const toImgCoords = (vx: number, vy: number): [number, number] => {
    const [px, py] = transformPoint(effectiveCtm, vx, vy);
    return [((px - bx0) / boxW) * imgW, ((by1 - py) / boxH) * imgH];
  };

  function paint(positions: Float32Array, colors: Uint8Array, vertex = 0) {
    const [x0, y0] = toImgCoords(positions[vertex * 2]!, positions[vertex * 2 + 1]!);
    const [x1, y1] = toImgCoords(positions[vertex * 2 + 2]!, positions[vertex * 2 + 3]!);
    const [x2, y2] = toImgCoords(positions[vertex * 2 + 4]!, positions[vertex * 2 + 5]!);
    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(denom) < 1e-6) return;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(imgW - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(imgH - 1, Math.ceil(Math.max(y0, y1, y2)));
    for (let iy = minY; iy <= maxY; iy++) {
      const py = iy + 0.5;
      for (let ix = minX; ix <= maxX; ix++) {
        const px = ix + 0.5;
        const w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / denom;
        const w1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const pIdx = (iy * imgW + ix) * 4;
          for (let channel = 0; channel < 3; channel++) {
            rgba[pIdx + channel] = Math.round(
              w0 * colors[vertex * 4 + channel]! +
              w1 * colors[vertex * 4 + 4 + channel]! +
              w2 * colors[vertex * 4 + 8 + channel]!
            );
          }
          rgba[pIdx + 3] = a8;
        }
      }
    }
  }

  const image: PdfEvaluatedImage = {
    name,
    matrix: [boxW, 0, 0, boxH, bx0, by0],
    width: imgW,
    height: imgH,
    colorSpace: "rgb",
    bitsPerComponent: 8,
    decodedRgba: rgba,
    ...(blendMode && blendMode !== "Normal" ? { blendMode } : {}),
    ...(clipRect ? { clipRect: [...clipRect] as [number, number, number, number] } : {}),
  };
  return {image, paint};
}

export function renderShadingDictToImage(...args:Parameters<typeof renderShadingDictToImageSteps>):PdfEvaluatedImage|undefined{
  const work=renderShadingDictToImageSteps(...args),result=work.next();
  if(!result.done){work.return(undefined);throw new PdfError("E_CAPABILITY","Stored functions require an asynchronous driver");}
  return result.value;
}

export function* renderShadingDictToImageSteps(
  doc: ParsedCosDocument,
  shDict: PdfCosDict,
  shadingCtm: Matrix6,
  targetBox: [number, number, number, number],
  fillAlpha: number,
  name: string,
  clipRect?: [number, number, number, number],
  shStream?: import("../ast.js").PdfCosStream,
  blendMode?: string,
  onAllocation?: (bytes: number) => void,
  sources?:WeakMap<PdfCosStream,PdfFunctionSource>
): Generator<PdfFunctionReadRequest,PdfEvaluatedImage|undefined,Uint8Array> {
  const stTypeNode = doc.resolve(dictGet(shDict, "ShadingType"));
  const shType = stTypeNode?.kind === "number" ? stTypeNode.value : 0;
  if ((shType === 4 || shType === 5 || shType === 6 || shType === 7) && shStream) {
    if(sources)throw new PdfError("E_CAPABILITY","Retained mesh functions require the mesh driver");
    return renderMeshShadingToImage(doc, shDict, shStream, shType, shadingCtm, targetBox, fillAlpha, name, clipRect, blendMode, onAllocation);
  }
  const fnNode = dictGet(shDict, "Function");
  if ((shType !== 1 && shType !== 2 && shType !== 3) || !fnNode) return undefined;

  const coordsArr = doc.resolveArray(dictGet(shDict, "Coords"));
  const coords = coordsArr
    ? coordsArr.items.map((it) => {
        const r = doc.resolve(it);
        return r?.kind === "number" ? r.value : 0;
      })
    : [];
  const domArr = doc.resolveArray(dictGet(shDict, "Domain"));
  const shDomain = domArr
    ? domArr.items.map((it) => {
        const r = doc.resolve(it);
        return r?.kind === "number" ? r.value : 0;
      })
    : shType === 1
      ? [0, 1, 0, 1]
      : [0, 1];
  const bboxArr = doc.resolveArray(dictGet(shDict, "BBox"));
  const shBBox =
    bboxArr && bboxArr.items.length >= 4
      ? bboxArr.items.slice(0, 4).map((it) => {
          const r = doc.resolve(it);
          return r?.kind === "number" ? r.value : 0;
        })
      : undefined;
  const bgArr = doc.resolveArray(dictGet(shDict, "Background"));
  const bgComps = bgArr
    ? bgArr.items.map((it) => {
        const r = doc.resolve(it);
        return r?.kind === "number" ? r.value : 0;
      })
    : undefined;

  let effectiveCtm: Matrix6 = [...shadingCtm] as Matrix6;
  if (shType === 1) {
    const shMatArr = doc.resolveArray(dictGet(shDict, "Matrix"));
    if (shMatArr && shMatArr.items.length >= 6) {
      const mn = (idx: number, fb = 0) => {
        const r = doc.resolve(shMatArr.items[idx]);
        return r?.kind === "number" ? r.value : fb;
      };
      const shMat: Matrix6 = [mn(0, 1), mn(1, 0), mn(2, 0), mn(3, 1), mn(4, 0), mn(5, 0)];
      effectiveCtm = multiplyMatrices(shMat, effectiveCtm);
    }
  }

  const extArr = doc.resolveArray(dictGet(shDict, "Extend"));
  const ext0Node = extArr && extArr.items[0] ? doc.resolve(extArr.items[0]) : undefined;
  const ext1Node = extArr && extArr.items[1] ? doc.resolve(extArr.items[1]) : undefined;
  const extendStart = ext0Node?.kind === "boolean" ? ext0Node.value : false;
  const extendEnd = ext1Node?.kind === "boolean" ? ext1Node.value : false;
  const csNode = doc.resolve(dictGet(shDict, "ColorSpace"));
  const csName = csNode?.kind === "name" ? csNode.decoded : "DeviceRGB";

  const [bx0, by0, bx1, by1] = targetBox;
  const boxW = Math.max(1, bx1 - bx0);
  const boxH = Math.max(1, by1 - by0);
  const imgW = Math.max(1, Math.min(256, Math.ceil(boxW)));
  const imgH = Math.max(1, Math.min(256, Math.ceil(boxH)));
  onAllocation?.(imgW * imgH * 4);
  const rgba = new Uint8Array(imgW * imgH * 4);
  if (bgComps && bgComps.length > 0) {
    const [bgr, bgg, bgb] = (yield* runColorProgramSteps(doc, convertContentColorSteps(Boolean(doc), csNode, csName, bgComps), sources));
    const br8 = Math.round(Math.max(0, Math.min(1, bgr)) * 255);
    const bg8 = Math.round(Math.max(0, Math.min(1, bgg)) * 255);
    const bb8 = Math.round(Math.max(0, Math.min(1, bgb)) * 255);
    const ba8 = Math.round(fillAlpha * 255);
    for (let p = 0; p < imgW * imgH * 4; p += 4) {
      rgba[p] = br8;
      rgba[p + 1] = bg8;
      rgba[p + 2] = bb8;
      rgba[p + 3] = ba8;
    }
  }

  const [a, b, c, d, e, f] = effectiveCtm;
  const det = a * d - b * c;
  if (Math.abs(det) <= 1e-8) return undefined;
  const [sa, sb, sc, sd, se, sf] = shadingCtm;
  const shadingDet = sa * sd - sb * sc;

  const t0Dom = shDomain[0] ?? 0;
  const t1Dom = shDomain[1] ?? 1;

  for (let iy = 0; iy < imgH; iy++) {
    const yPdf = by1 - ((iy + 0.5) / imgH) * boxH;
    const dyPdf = yPdf - f;
    for (let ix = 0; ix < imgW; ix++) {
      const xPdf = bx0 + ((ix + 0.5) / imgW) * boxW;
      const dxPdf = xPdf - e;
      const xs = (d * dxPdf - c * dyPdf) / det;
      const ys = (-b * dxPdf + a * dyPdf) / det;

      if (shBBox) {
        // PDF.js keeps BBox in shading space, before a Type 1 function's
        // Matrix maps its domain into that space.
        const bboxX = (sd * (xPdf - se) - sc * (yPdf - sf)) / shadingDet;
        const bboxY = (-sb * (xPdf - se) + sa * (yPdf - sf)) / shadingDet;
        if (bboxX < shBBox[0]! || bboxX > shBBox[2]! || bboxY < shBBox[1]! || bboxY > shBBox[3]!) continue;
      }

      let comps: number[] | undefined;
      if (shType === 1) {
        const xmin = shDomain[0] ?? 0;
        const xmax = shDomain[1] ?? 1;
        const ymin = shDomain[2] ?? 0;
        const ymax = shDomain[3] ?? 1;
        if (xs >= xmin && xs <= xmax && ys >= ymin && ys <= ymax) {
          comps = yield* evalShadingFunctionSteps(doc, fnNode, [xs, ys], sources);
        }
      } else {
        let rawT: number | undefined;
        if (shType === 2 && coords.length >= 4) {
          const [x0, y0, x1, y1] = coords as [number, number, number, number];
          const dx = x1 - x0;
          const dy = y1 - y0;
          const lenSq = dx * dx + dy * dy;
          if (lenSq > 1e-8) {
            const u = ((xs - x0) * dx + (ys - y0) * dy) / lenSq;
            if (u >= 0 && u <= 1) rawT = u;
            else if (u < 0 && extendStart) rawT = 0;
            else if (u > 1 && extendEnd) rawT = 1;
          }
        } else if (shType === 3 && coords.length >= 6) {
          const [x0, y0, r0, x1, y1, r1] = coords as [number, number, number, number, number, number];
          if (Math.abs(x1 - x0) < 1e-6 && Math.abs(y1 - y0) < 1e-6) {
            const dist = Math.hypot(xs - x0, ys - y0);
            const dr = r1 - r0;
            if (Math.abs(dr) > 1e-8) {
              const u = (dist - r0) / dr;
              if (u >= 0 && u <= 1) rawT = u;
              else if (u < 0 && extendStart) rawT = 0;
              else if (u > 1 && extendEnd) rawT = 1;
            }
          } else {
            const dx = x1 - x0, dy = y1 - y0, dr = r1 - r0;
            const qa = dx * dx + dy * dy - dr * dr;
            const qb = -2 * ((xs - x0) * dx + (ys - y0) * dy + r0 * dr);
            const qc = (xs - x0) * (xs - x0) + (ys - y0) * (ys - y0) - r0 * r0;
            let bestS: number | undefined;
            if (Math.abs(qa) < 1e-8) {
              if (Math.abs(qb) > 1e-8) bestS = -qc / qb;
            } else {
              const disc = qb * qb - 4 * qa * qc;
              if (disc >= 0) {
                const sqrtD = Math.sqrt(disc);
                const s1 = (-qb + sqrtD) / (2 * qa);
                const s2 = (-qb - sqrtD) / (2 * qa);
                const cand = [s1, s2].filter((s) => r0 + s * dr >= 0);
                bestS = cand.find((s) => s >= 0 && s <= 1) ?? cand[0];
              }
            }
            if (bestS !== undefined) {
              if (bestS >= 0 && bestS <= 1) rawT = bestS;
              else if (bestS < 0 && extendStart) rawT = 0;
              else if (bestS > 1 && extendEnd) rawT = 1;
            }
          }
        }
        if (rawT !== undefined) {
          const tParam = t0Dom + rawT * (t1Dom - t0Dom);
          comps = yield* evalShadingFunctionSteps(doc, fnNode, [tParam], sources);
        }
      }

      if (comps !== undefined) {
        const [r, g, bl] = (yield* runColorProgramSteps(doc, convertContentColorSteps(Boolean(doc), csNode, csName, comps), sources));
        const pIdx = (iy * imgW + ix) * 4;
        rgba[pIdx] = Math.round(Math.max(0, Math.min(1, r)) * 255);
        rgba[pIdx + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
        rgba[pIdx + 2] = Math.round(Math.max(0, Math.min(1, bl)) * 255);
        rgba[pIdx + 3] = Math.round(fillAlpha * 255);
      }
    }
  }

  return {
    name,
    matrix: [boxW, 0, 0, boxH, bx0, by0],
    width: imgW,
    height: imgH,
    colorSpace: "rgb",
    bitsPerComponent: 8,
    decodedRgba: rgba,
    ...(blendMode && blendMode !== "Normal" ? { blendMode } : {}),
    ...(clipRect ? { clipRect: [...clipRect] as [number, number, number, number] } : {}),
  };
}

export function isOptionalContentVisible(doc: ParsedCosDocument | undefined, ocNode: PdfCosNode | undefined): boolean {
  if (!doc || !ocNode) return true;
  const work = optionalContentVisibilitySteps(ocNode);
  let step = work.next();
  while (!step.done) {
    if (step.value.kind !== "resolve" && step.value.kind !== "catalog") throw new TypeError("Expected a PDF object request");
    step = work.next({ kind: "resolved", node: doc.resolve(step.value.kind === "catalog" ? doc.rootRef : step.value.node) });
  }
  return step.value;
}

function* resolveEvaluationNode(node: PdfCosNode | undefined, storeRootArray = false, arrayPathPrefix?: readonly string[], storeRootDictionary = false): EvaluationWork<PdfCosNode | undefined> {
  if (!node) return undefined;
  const result = yield { kind: "resolve", node, ...(storeRootDictionary ? {storeRootDictionary} : {}), ...(storeRootArray ? { storeRootArray } : {}), ...(arrayPathPrefix ? { arrayPathPrefix } : {}) };
  if (!result || !("kind" in result) || result.kind !== "resolved") throw new TypeError("Expected a resolved PDF object");
  return result.node;
}
function* resolveEvaluationDict(node: PdfCosNode | undefined, arrayPathPrefix?: readonly string[], storeRootDictionary = false): EvaluationWork<PdfCosDict | undefined> {
  const resolved = yield* resolveEvaluationNode(node, false, arrayPathPrefix, storeRootDictionary);
  return resolved?.kind === "dict" ? resolved : resolved?.kind === "stream" ? resolved.dict : undefined;
}
function* lookupEvaluationDictionary(dict: PdfCosDict | undefined, key: string, preserveDeferred = false): EvaluationWork<PdfCosNode | undefined> {
  if (!dict) return undefined;
  if (!dict.storedEntries) return dictGet(dict, key);
  const result = yield {kind: "dictionary-value", dict, key, ...(preserveDeferred ? {preserveDeferred} : {})};
  if (!result || !("kind" in result) || result.kind !== "resolved") throw new TypeError("Expected a PDF dictionary value");
  return result.node;
}
function* resolveEvaluationArray(node: PdfCosNode | undefined, storeRootArray = false, arrayPathPrefix?: readonly string[]): EvaluationWork<import("../ast.js").PdfCosArray | undefined> {
  const resolved = yield* resolveEvaluationNode(node, storeRootArray, arrayPathPrefix);
  return resolved?.kind === "array" ? resolved : undefined;
}

/** Read the fixed prefix consumed by a graphics-state field. */
function* evaluationArrayPrefix(array: import("../ast.js").PdfCosArray, count: number): EvaluationWork<PdfCosNode[]> {
  if (!array.storedItems) return array.items.slice(0, count);
  const items = array.storedItems;
  if (!Number.isSafeInteger(items.length) || items.length < 0) throw new RangeError("Invalid stored array length");
  const prefix: PdfCosNode[] = [];
  let position = items.position;
  for (let i = 0; i < Math.min(count, items.length); i++) {
    const reply = yield { kind: "array-item", items, position };
    if (!reply || !("kind" in reply) || reply.kind !== "resolved" || reply.node?.kind !== "array") throw new TypeError("Expected stored array item");
    const [next, value] = reply.node.items;
    if (next?.kind !== "number" || !value) throw new TypeError("Expected stored array record");
    position = next.value;
    prefix.push(value);
  }
  if (items.length <= count && position !== -1) throw new PdfError("E_PARSE", "Invalid stored array terminator");
  return prefix;
}

/** Visit backed arrays without a second resident list or membership set. */
function* visitEvaluationArray(array: import("../ast.js").PdfCosArray, visit: (node: PdfCosNode) => EvaluationWork<void>): EvaluationWork<void> {
  if (!array.storedItems) { for (const item of array.items) yield* visit(item); return; }
  const items = array.storedItems;
  if (!Number.isSafeInteger(items.length) || items.length < 0) throw new RangeError("Invalid stored array length");
  let position = items.position;
  for (let i = 0; i < items.length; i++) {
    const reply = yield { kind: "array-item", items, position };
    if (!reply || !("kind" in reply) || reply.kind !== "resolved" || reply.node?.kind !== "array") throw new TypeError("Expected stored array item");
    const [next, value] = reply.node.items;
    if (next?.kind !== "number" || !value) throw new TypeError("Expected stored array record");
    position = next.value;
    yield* visit(value);
  }
  if (position !== -1) throw new PdfError("E_PARSE", "Invalid stored array terminator");
}

export function* optionalContentVisibilitySteps(ocNode: PdfCosNode | undefined): EvaluationWork<boolean> {
  if (!ocNode) return true;
  const resolved = yield* resolveEvaluationNode(ocNode);
  const ocDict = resolved?.kind === "dict" ? resolved : resolved?.kind === "stream" ? resolved.dict : undefined;
  if (!ocDict) return true;

  const root = yield { kind: "catalog" };
  const catalog = root && "kind" in root && root.kind === "resolved" && root.node?.kind === "dict" ? root.node : undefined;
  const ocProps = catalog ? yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(catalog, "OCProperties", true)) : undefined;
  const dDict = ocProps ? yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(ocProps, "D", true)) : undefined;
  const baseStateNode = dDict ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(dDict, "BaseState", true)) : undefined;
  const baseStateOff = baseStateNode?.kind === "name" && baseStateNode.decoded === "OFF";

  const onArray = dDict ? yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(dDict, "ON", true), false, ["ON"]) : undefined;
  const offArray = dDict ? yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(dDict, "OFF", true), false, ["OFF"]) : undefined;
  function* containsReference(array: import("../ast.js").PdfCosArray | undefined, number: number): EvaluationWork<boolean> {
    if (!array) return false;
    if (!array.storedItems) return array.items.some(item => item.kind === "ref" && (item.objectNumber === number || Number.isNaN(item.objectNumber) && Number.isNaN(number)));
    const reply = yield { kind: "array-reference", items: array.storedItems, objectNumber: number };
    if (!reply || !("kind" in reply) || reply.kind !== "resolved" || reply.node?.kind !== "boolean") throw new TypeError("Expected stored reference membership");
    return reply.node.value;
  }

  function* isSingleOcgOn(node: PdfCosNode | undefined): EvaluationWork<boolean> {
    if (!node) return true;
    const refObjNum = node.kind === "ref" ? node.objectNumber : undefined;
    const dict = yield* resolveEvaluationDict(node);
    if (dict) {
      const usageDict = yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(dict, "Usage", true));
      const viewDict = usageDict ? yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(usageDict, "View", true)) : undefined;
      const viewState = viewDict ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(viewDict, "ViewState", true)) : undefined;
      if (viewState?.kind === "name") {
        if (viewState.decoded === "OFF") return false;
        if (viewState.decoded === "ON") return true;
      }
    }
    if (refObjNum !== undefined) {
      if (yield* containsReference(offArray, refObjNum)) return false;
      if (yield* containsReference(onArray, refObjNum)) return true;
    }
    return !baseStateOff;
  };

  // Every node goes through the driver so stored reads, cancellation and
  // cumulative resource admission also cover expressions that will be hidden.
  function* evaluateExpression(node: PdfCosNode, depth = 0): EvaluationWork<boolean> {
    // Indirect arrays can form cycles without increasing parser nesting depth.
    // Bound active generator frames as well as those cyclic object graphs.
    if (depth >= 128) throw new PdfError("E_LIMIT", "PDF visibility expression depth limit exceeded");
    const value = yield* resolveEvaluationNode(node, true, ["VE"]);
    if (value?.kind !== "array") {
      if (depth === 0 || value?.kind !== "dict") throw new PdfError("E_PARSE", "Invalid PDF visibility expression operand");
      const type = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(value, "Type"));
      if (type?.kind !== "name" || type.decoded !== "OCG") throw new PdfError("E_PARSE", "Invalid PDF visibility expression group");
      return yield* isSingleOcgOn(node);
    }
    let operator: string | undefined, result = false, count = 0;
    function* visitOperand(operand: PdfCosNode): EvaluationWork<void> {
      if (count++ === 0) {
        const name = yield* resolveEvaluationNode(operand);
        if (name?.kind !== "name" || !["And", "Or", "Not"].includes(name.decoded)) throw new PdfError("E_PARSE", "Invalid PDF visibility expression operator");
        operator = name.decoded;
        result = operator === "And";
      } else {
        if (operator === "Not" && count > 2) throw new PdfError("E_PARSE", "Invalid PDF visibility expression arity");
        const visible = yield* evaluateExpression(operand, depth + 1);
        if (operator === "Not") result = !visible;
        else if (operator === "And") result = result && visible;
        else result = result || visible;
      }
    }
    yield* visitEvaluationArray(value, visitOperand);
    if (count < 2) throw new PdfError("E_PARSE", "Invalid PDF visibility expression arity");
    return result;
  }

  const typeNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(ocDict, "Type", true));
  const typeName = typeNode?.kind === "name" ? typeNode.decoded : "";
  if (typeName === "OCMD") {
    const expression = yield* lookupEvaluationDictionary(ocDict, "VE", true);
    if (expression && expression.kind !== "null") return yield* evaluateExpression(expression);
    const pNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(ocDict, "P", true));
    const policy = pNode?.kind === "name" ? pNode.decoded : "AnyOn";
    const ocgsEntry = yield* lookupEvaluationDictionary(ocDict, "OCGs", true);
    const ocgsArr = yield* resolveEvaluationArray(ocgsEntry, false, ["OCGs"]);
    let anyOn = false, anyOff = false, count = 0;
    function* visitMember(member: PdfCosNode): EvaluationWork<void> {
      const on = yield* isSingleOcgOn(member);
      anyOn ||= on; anyOff ||= !on; count++;
    }
    if (ocgsArr) yield* visitEvaluationArray(ocgsArr, visitMember);
    else if (ocgsEntry) yield* visitMember(ocgsEntry);
    if (!count) return true;
    if (policy === "AllOn") return !anyOff;
    if (policy === "AnyOff") return anyOff;
    if (policy === "AllOff") return !anyOn;
    return anyOn;
  }
  return yield* isSingleOcgOn(ocNode);
}

export function evaluateMaskTransfer(doc: ParsedCosDocument, transfer: PdfCosNode): Uint8Array {
  const work=evaluateMaskTransferSteps(doc,transfer),result=work.next();
  if(!result.done){work.return(new Uint8Array());throw new PdfError("E_CAPABILITY","Stored functions require an asynchronous driver");}
  return result.value;
}

export function* evaluateMaskTransferSteps(doc:ParsedCosDocument,transfer:PdfCosNode,sources?:WeakMap<PdfCosStream,PdfFunctionSource>):Generator<PdfFunctionReadRequest,Uint8Array,Uint8Array>{
  const values=new Uint8Array(256);
  for(let i=0;i<256;i++)values[i]=Math.floor(kClamp(Math.fround((yield* evalShadingFunctionSteps(doc,transfer,Math.fround(i/255),sources))[0]??0))*255);
  return values;
}

/** Transfer functions are sampled in device RGB space; the fourth (gray)
 * function in an array is unused by the RGB raster target. */
export function* evaluateTransferMapsSteps(functions: readonly PdfCosNode[]): Generator<PdfMaskParameterRequest, readonly Uint8Array[], unknown> {
  const maps: Uint8Array[] = [];
  for (const node of functions.slice(0, 3)) {
    const fn = (yield { kind: "resolve", node, storeRootDictionary: true }) as PdfCosNode | undefined;
    if (fn?.kind === "name" && fn.decoded === "Identity") maps.push(Uint8Array.from({ length: 256 }, (_, i) => i));
    else if (fn?.kind === "dict" || fn?.kind === "stream") maps.push((yield { kind: "transfer", node: fn }) as Uint8Array);
    else throw new PdfError("E_PARSE", "Invalid PDF color transfer function");
  }
  return maps.length === 1 ? [maps[0]!, maps[0]!, maps[0]!] : maps;
}

export function* resolveMaskParameterSteps(mask: PdfCosDict, form: PdfCosStream, activeResources: PdfCosDict | undefined): Generator<PdfMaskParameterRequest, Pick<PdfSoftMask, "backdrop" | "transferMap">, unknown> {
  const groupNode = (yield {kind:"dictionary-value",dict:form.dict,key:"Group",preserveDeferred:true}) as PdfCosNode | undefined;
  const resolvedGroup = (yield {kind:"resolve",node:groupNode,storeRootDictionary:true}) as PdfCosNode | undefined;
  const group = resolvedGroup?.kind === "stream" ? resolvedGroup.dict : resolvedGroup?.kind === "dict" ? resolvedGroup : undefined;
  const colorSpace = group ? (yield {kind:"dictionary-value",dict:group,key:"CS"}) as PdfCosNode | undefined : undefined;
  // Device spaces consume at most four components. Keep custom tint-function
  // inputs intact until their own evaluator can consume backed component state.
  const device = !colorSpace || colorSpace.kind === "name" && ["DeviceGray", "G", "DeviceRGB", "RGB", "DeviceCMYK", "CMYK"].includes(colorSpace.decoded);
  const bc = (yield {kind:"dictionary-value",dict:mask,key:"BC",preserveDeferred:true}) as PdfCosNode | undefined;
  const components = (yield {kind:"numeric-array",node:bc,owner:mask,count:device ? 4 : Infinity}) as number[] | undefined;
  const [r, g, b] = components ? yield* convertContentColorSteps(true, colorSpace, "DeviceRGB", components, activeResources) : [0, 0, 0];
  const transferNode = (yield { kind: "dictionary-value", dict: mask, key: "TR", preserveDeferred: true }) as PdfCosNode | undefined;
  const transfer = (yield { kind: "resolve", node: transferNode, storeRootDictionary: true }) as PdfCosNode | undefined;
  const transferMap = transfer?.kind === "dict" || transfer?.kind === "stream"
    ? (yield { kind: "transfer", node: transfer }) as Uint8Array
    : undefined;
  return { backdrop: { r, g, b }, transferMap };
}

export interface PdfContentEvaluationOptions {
  readonly colorProfiles?: PdfColorProfiles | undefined;
  readonly overprint?: boolean | undefined;
  /** Maximum content nesting at a Form invocation (default 100). A non-negative
   * safe integer, independent of COS parser depth; also bounds circular Forms. */
  readonly maxFormDepth?: number | undefined;
  readonly pageIndex: number;
  readonly width: number;
  readonly height: number;
  readonly origin?: readonly [number, number] | undefined;
  readonly rotation?: 0 | 90 | 180 | 270 | undefined;
  readonly nodes: Iterable<PdfContentEvent>;
  readonly cosDoc?: ParsedCosDocument | undefined;
  readonly resourcesDict?: PdfCosDict | undefined;
  readonly annotations?: readonly PdfLinkAnnotation[] | undefined;
  readonly skipImages?: boolean | undefined;
  /** Text extraction still evaluates outlines used by clips, patterns and Type3 painting. */
  readonly skipGlyphOutlines?: boolean | undefined;
  /** Splash font-engine switch; Type3 content remains paintable. */
  readonly useFreeType?: boolean | undefined;
  readonly onWarning?: ((message: string) => void) | undefined;
  /** Raster consumers need completed outlines, without extraction-only glyph metrics. */
  readonly glyphsAsPaths?: boolean | undefined;
  /** Original encoded glyph span and its equivalent TJ displacement for content editing. */
  readonly onTextGlyph?: ((token: PdfCosString, offset: number, byteLength: number, bbox: PdfRect, displacement: number) => void) | undefined;
  /** Supply editable nodes for a particular Form occurrence, retaining its inherited state. */
  readonly onFormContent?: ((node: Extract<PdfContentNode, { kind: "xobject" }>, form: PdfCosStream, resources: PdfCosDict | undefined, matrix: Matrix6) => Iterable<PdfContentEvent>) | undefined;
  /** Intrinsic mesh geometry and shading surfaces, admitted before allocation.
   * Resource decoding and color/function state have separate owners. */
  readonly onShadingAllocation?: ((bytes: number) => void) | undefined;
}
export interface PdfEvaluationOperation {
  readonly kind: "paint";
  readonly operation: PdfPaintOperation;
  /** The operation belongs to a captured group rather than the page paint list. */
  readonly captured: boolean;
  /** Mask paint is excluded from the page's text/image extraction views. */
  readonly insideSoftMask: boolean;
}

/** Identity of one nested content traversal. Drivers own and close its cursor. */
export interface PdfEvaluationContentSource { readonly stream: PdfCosStream }

export interface PdfEvaluationShadingRequest {
  readonly kind: "shading";
  readonly dict: PdfCosDict;
  readonly matrix: Matrix6;
  readonly bounds: [number, number, number, number];
  readonly alpha: number;
  readonly name: string;
  readonly clipRect: [number, number, number, number] | undefined;
  readonly stream: PdfCosStream | undefined;
  readonly blendMode: string | undefined;
}

interface EvaluationFrame {pushed:boolean;hidden:boolean;mcid:number|undefined;actualText:string|PdfStoredBytes|undefined;actualTextSpan:number|undefined;savedState?:GraphicsState;resourceScope?:boolean}

export type PdfEvaluationRequest = { readonly kind: "dictionary-value"; readonly dict: PdfCosDict; readonly key: string; readonly preserveDeferred?: boolean } | { readonly kind: "array-reference"; readonly items: import("../ast.js").PdfStoredItems; readonly objectNumber: number } | { readonly kind: "dash-array"; readonly array: import("../ast.js").PdfCosArray; readonly storage: PdfPixelStorage; readonly resolveReferences?: boolean } | { readonly kind: "array-item"; readonly items: import("../ast.js").PdfStoredItems; readonly position: number } | { readonly kind: "string-bytes"; readonly value: import("../ast.js").PdfStoredBytes; readonly offset: number; readonly length: number } | {readonly kind:"font-width";readonly widths:import("../fonts/stored-widths.js").StoredFontWidths;readonly code:number}
  | {readonly kind:"font-unicode";readonly lookup:(code:number)=>Promise<string|undefined>;readonly code:number}
  | {readonly kind:"truetype-number";readonly font:StoredTrueTypeFont;readonly operation:"id"|"width";readonly code:number}
  | {readonly kind:"truetype-path";readonly font:{glyphSegments(code:number):AsyncIterable<PdfPathSegment>|Iterable<PdfPathSegment>;storedSegments?(code:number,storage:PdfPixelStorage,signal?:AbortSignal):AsyncIterable<PdfPathSegment>};readonly glyphId:number;readonly storage:PdfPixelStorage}
  | {readonly kind:"cmap-lookup";readonly map:StoredCMap;readonly code:number} | {readonly kind:"cmap-character";readonly map:StoredCMap;readonly bytes:Uint8Array;readonly offset:number} | {readonly kind:"cid-gid";readonly map:import("../fonts/stored-cid-map.js").StoredCidMap;readonly code:number} | {readonly kind:"frame-push";readonly stack:StoredMetadataStack<EvaluationFrame>;readonly frame:EvaluationFrame}
  | {readonly kind:"frame-pop";readonly stack:StoredMetadataStack<EvaluationFrame>} | {readonly kind:"capture-append";readonly writer:StoredOperationsWriter;readonly operation:PdfPaintOperation} | PdfEvaluationShadingRequest | PdfEvaluationOperation | { readonly kind: "node"; readonly source?: PdfEvaluationContentSource }
  | { readonly kind: "append-clip"; readonly storage: PdfPixelStorage; readonly previous: PdfStoredClipPaths | undefined; readonly clip: PdfClipPath }
  | { readonly kind: "path-append"; readonly writer: StoredPathWriter; readonly segments: readonly PdfPathSegment[]; readonly storedSegments?: PdfStoredPath }
  | { readonly kind: "path-finish"; readonly writer: StoredPathWriter }
  | { readonly kind: "transform-path"; readonly path: PdfStoredPath; readonly matrix: Matrix6; readonly close: boolean }
  | { readonly kind: "font"; readonly name: string; readonly resources: PdfCosDict | undefined }
  | { readonly kind: "resolve"; readonly node: PdfCosNode; readonly storeRootArray?: boolean; readonly storeRootDictionary?: boolean; readonly arrayPathPrefix?: readonly string[] }
  | { readonly kind: "catalog" }
  | { readonly kind: "close-content"; readonly source: PdfEvaluationContentSource }
  | { readonly kind: "transfer-functions"; readonly functions: readonly PdfCosNode[] }
  | { readonly kind: "mask-parameters"; readonly mask: PdfCosDict; readonly form: PdfCosStream; readonly resources: PdfCosDict | undefined }
  | { readonly kind: "color"; readonly name: string; readonly components: readonly number[]; readonly resources: PdfCosDict | undefined }
  | { readonly kind: "inline-image"; readonly matrix: Matrix6; readonly dict: PdfCosDict; readonly data: Uint8Array | PdfContentRange; readonly resources: PdfCosDict | undefined; readonly fillColor: Parameters<typeof decodeInlineImageNodeToRgba>[4] }
  | { readonly kind: "image"; readonly matrix: Matrix6; readonly stream: PdfCosStream; readonly resources: PdfCosDict | undefined; readonly fillColor: Parameters<typeof decodeXObjectImageToRgba>[3] };
export type PdfEvaluationResult = { readonly kind: "dash-array"; readonly value: import("../ast.js").PdfStoredDash | undefined } | {readonly kind:"frame";readonly value:EvaluationFrame|undefined} | PdfStoredClipPaths | PdfStoredPath | PdfContentEvent | ResolvedPageFont
  | { readonly kind: "shading"; readonly image: PdfEvaluatedImage | undefined }
  | { readonly kind: "color"; readonly value: readonly [number, number, number] }
  | { readonly kind: "resolved"; readonly node: PdfCosNode | undefined }
  | { readonly kind: "transfer-functions"; readonly value: readonly Uint8Array[] }
  | { readonly kind: "mask-parameters"; readonly value: Pick<PdfSoftMask, "backdrop" | "transferMap"> }
  | { readonly kind: "decoded-image"; readonly image: ReturnType<typeof decodeXObjectImageToRgba> | (Omit<ReturnType<typeof decodeXObjectImageToRgba>, "rgba"> & {readonly storedRgba: import("../ast.js").PdfStoredPixels}) } | undefined;
type EvaluationWork<T = void> = Generator<PdfEvaluationRequest, T, PdfEvaluationResult>;
type FontScope = ReadonlyArray<PdfCosDict | undefined>;

function closeEvaluationIterators(iterators: ReadonlyArray<Pick<Iterator<unknown>, "return"> | undefined>, failed: boolean): void {
  let cleanupFailure: { error: unknown } | undefined;
  for (const iterator of iterators) {
    try { iterator?.return?.(); } catch (error) { cleanupFailure ??= { error }; }
  }
  if (!failed && cleanupFailure) throw cleanupFailure.error;
}

/** Pull evaluated operations while the driver supplies content and resources.
 * Retained geometry and composite captures can use caller backing.
 * The driver owns
 * resource admission and cursor cleanup, including on early return or failure. */
export function* evaluateContentSteps(params: Omit<PdfContentEvaluationOptions, "nodes"> & { readonly geometryStorage?: PdfPixelStorage | undefined; readonly geometrySignal?: AbortSignal | undefined }): EvaluationWork {
  const maxFormDepth = params.maxFormDepth ?? 100;
  if (!Number.isSafeInteger(maxFormDepth) || maxFormDepth < 0) throw new RangeError("Invalid maxFormDepth");
  const fonts: FontScope = [params.resourcesDict];
  // Keep only the most recent shading surface for this traversal. Translation
  // changes placement, not samples, when the target bounds move with the CTM.
  // Exact comparisons deliberately miss reuse when floating-point bounds differ.
  let lastShading: { source: PdfCosNode; request: PdfEvaluationShadingRequest; samples: number[]; image: PdfEvaluatedImage } | undefined;
  function* shadingImage(source: PdfCosNode, request: PdfEvaluationShadingRequest): EvaluationWork<PdfEvaluatedImage | undefined> {
    const { matrix, bounds } = request;
    const samples = [matrix[0], matrix[1], matrix[2], matrix[3], bounds[0] - matrix[4], bounds[1] - matrix[5],
      bounds[2] - bounds[0], bounds[3] - bounds[1], request.alpha];
    const previous = lastShading;
    const sameSource = previous && (source === previous.source || source.kind === "ref" && previous.source.kind === "ref" &&
      source.objectNumber === previous.source.objectNumber && source.generationNumber === previous.source.generationNumber);
    if (sameSource && request.blendMode === previous.request.blendMode &&
        samples.every((value, index) => Number.isFinite(value) && value === previous.samples[index])) {
      const [a, b, c, d, x, y] = previous.image.matrix;
      return { ...previous.image, name: request.name,
        matrix: [a, b, c, d, x + bounds[0] - previous.request.bounds[0], y + bounds[1] - previous.request.bounds[1]],
        clipRect: request.clipRect ? [...request.clipRect] : undefined };
    }
    lastShading = undefined;
    const rendered = yield request;
    if (!rendered || !("kind" in rendered) || rendered.kind !== "shading") throw new TypeError("Expected a rendered PDF shading");
    if (rendered.image) lastShading = { source, request, samples, image: rendered.image };
    return rendered.image;
  }
  function* selectedFont(scopes: FontScope, name: string): EvaluationWork<ResolvedPageFont | undefined> {
    for (const resources of scopes) {
      const font = yield { kind: "font", resources, name };
      if (font && "kind" in font) throw new TypeError("Expected a resolved PDF font");
      if (font) return font;
    }
    return undefined;
  }
  let capturedOperations: PdfPaintOperation[] | StoredOperationsWriter | undefined;
  let insideSoftMask = false, maskIdentity = 0;
  let type3Depth = 0;
  let textShowSequence = 0;
  let actualTextSequence = 0;
  const actualTextScopes = new WeakMap<object, number>();
  function* emit(operation: PdfPaintOperation): EvaluationWork {
    // Each call owns its new operation and its path/glyph/group value until
    // publication. Images may come from the caller, so copy those before adding
    // graphics state. Never copy an entire glyph merely to attach its clips.
    if (type3Depth > 0) Object.assign(operation, { textSource: true });
    if (params.overprint && (operation.kind === "path" || operation.kind === "glyph")) {
      const state = curState();
      const paint = (color: PdfRgbColor | undefined, enabled: boolean) => color?.cmyk && enabled && state.overprintMode === 1
        ? { ...color, overprintMask: color.cmyk.reduce((mask, value, channel) => value === 0 ? mask : mask | (1 << channel), 0) } : color;
      const path = operation.kind === "path" ? operation.value : operation.value.outline;
      if (path) Object.assign(path, { fillColor: paint(path.fillColor, state.fillOverprint), strokeColor: paint(path.strokeColor, state.strokeOverprint) });
      if (operation.kind === "glyph") Object.assign(operation.value, { color: paint(operation.value.color, state.fillOverprint) });
    }
    const { clipPaths, storedClipPaths, clipImages, softMask, transferMaps } = curState();
    if (operation.kind === "image" && (clipPaths || storedClipPaths || clipImages || softMask || transferMaps))
      Object.assign(operation, { value: { ...operation.value } });
    if (transferMaps && operation.kind !== "group") Object.assign(operation.value, { transferMaps });
    if (clipPaths) Object.assign(operation.value, { clipPaths });
    if (storedClipPaths) Object.assign(operation.value, { storedClipPaths });
    if (clipImages) Object.assign(operation.value, { clipImages });
    if (softMask) Object.assign(operation.value, { softMask });
    if (capturedOperations instanceof StoredOperationsWriter) yield {kind:"capture-append",writer:capturedOperations,operation};
    else capturedOperations?.push(operation);
    yield { kind: "paint", operation, captured: capturedOperations !== undefined, insideSoftMask };
  };

  const initialState: GraphicsState = {
    ctm: [1, 0, 0, 1, 0, 0],
    initialCtm: [1, 0, 0, 1, 0, 0],
    strokeColor: { r: 0, g: 0, b: 0 },
    fillColor: { r: 0, g: 0, b: 0 },
    strokeOverprint: false, fillOverprint: false, overprintMode: 0,
    strokeNonmarking: false,
    fillNonmarking: false,
      strokeAlpha: 1,
      fillAlpha: 1,
      strokeWidth: 1,
      lineCap: 0,
      lineJoin: 0,
      miterLimit: 10,
      fontName: "Helvetica",
    fontSize: 12,
    charSpace: 0,
    wordSpace: 0,
    horizScale: 100,
    leading: 0,
    rise: 0,
    textRenderMode: 0,
    fillColorSpaceName: "DeviceGray",
    strokeColorSpaceName: "DeviceGray",
  };

  const stateStack: GraphicsState[] = [initialState];
  const curState = (): GraphicsState => stateStack[stateStack.length - 1]!;
  function* appendClip(state: GraphicsState, clip: PdfClipPath): EvaluationWork {
    if (params.geometryStorage) {
      const reply = yield {kind:"append-clip",storage:params.geometryStorage,previous:state.storedClipPaths,clip};
      if (!reply || !("kind" in reply) || reply.kind !== "stored-clips") throw new TypeError("Expected a stored clip snapshot");
      state.storedClipPaths = reply;
    } else state.clipPaths = [...(state.clipPaths ?? []), clip];
  }


  function* fontWidth(font:ResolvedPageFont,code:number,widths=font.widths):EvaluationWork<number|undefined>{
    if("storedWidths" in widths){
      const cached = widths.cached;
      if (cached.has(code)) {
        const value = cached.get(code);
        if (value === undefined || Number.isFinite(value)) return value;
      }
      const reply=yield {kind:"font-width",widths,code};
      if(!reply||!("kind" in reply)||reply.kind!=="resolved")throw new TypeError("Expected font width");
      return reply.node?.kind==="number"?reply.node.value:undefined;
    }
    return widths.get(code);
  }

  function* decodeStoredTextToken(stored: PdfStoredBytes, font: ResolvedPageFont | undefined): Generator<{ byteLength: number; charCode: number; cid?: number; isSpace: boolean; unicode: string } | PdfEvaluationRequest, void, PdfEvaluationResult> {
    let offset = 0;
    while (offset < stored.byteLength) {
      const length = Math.min(4096, stored.byteLength - offset);
      const reply = yield { kind: "string-bytes", value: stored, offset, length };
      if (!reply || !("kind" in reply) || reply.kind !== "resolved" || reply.node?.kind !== "string") throw new TypeError("Expected stored text bytes");
      const bytes = reply.node.bytes;
      if (bytes.length !== length) throw new PdfError("E_PARSE", "Incomplete stored PDF string");
      const final = offset + length === stored.byteLength;
      const work = decodeFontCharacters(bytes, font);
      let consumed = 0;
      try {
        let step = work.next();
        while (!step.done) {
          if (!("charCode" in step.value)) { step = work.next(yield step.value); continue; }
          consumed += step.value.byteLength;
          yield step.value;
          // CMap characters contain at most four bytes. Leave three bytes of
          // lookahead until the next range, without changing final-token recovery.
          if (!final && consumed >= length - 3) break;
          step = work.next();
        }
      } finally { work.return(); }
      if (final) return;
      if (!consumed) throw new PdfError("E_PARSE", "Stored text decoder made no progress");
      offset += consumed;
    }
  }

  function* textArrayItems(command: Extract<import("../ast.js").PdfTextCommand, { kind: "show-text-array" }>): Generator<PdfCosNode | PdfEvaluationRequest, void, PdfEvaluationResult> {
    if (!command.storedItems) { yield* command.items; return; }
    if (!Number.isSafeInteger(command.storedItems.length) || command.storedItems.length < 0) throw new RangeError("Invalid stored array length");
    let position = command.storedItems.position;
    for (let i = 0; i < command.storedItems.length; i++) {
      const reply = yield { kind: "array-item", items: command.storedItems, position };
      if (!reply || !("kind" in reply) || reply.kind !== "resolved" || reply.node?.kind !== "array") throw new TypeError("Expected stored text array item");
      const [next, value] = reply.node.items;
      if (next?.kind !== "number" || !value) throw new TypeError("Expected stored text array record");
      position = next.value;
      if (value.kind === "string" || value.kind === "number") yield value;
    }
    if (position !== -1) throw new PdfError("E_PARSE", "Invalid stored text array terminator");
  }

  function* resolveScColorOperands(
    csName: string,
    ops: readonly import("../ast.js").PdfCosNode[],
    activeResources: PdfCosDict | undefined
  ): EvaluationWork<PdfRgbColor> {
    const comps: number[] = [];
    for (const op of ops) {
      if (op.kind === "number") comps.push(op.value);
    }
    if (comps.length === 0) return { r: 0, g: 0, b: 0 };
    if ((csName === "DeviceRGB" || csName === "RGB") && activeResources) {
      const spaces = yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(activeResources, "ColorSpace"), ["Resources", "ColorSpace"]);
      if (yield* lookupEvaluationDictionary(spaces, "DefaultRGB")) csName = "DefaultRGB";
    }
    let rgb: readonly [number, number, number];
    if (!params.colorProfiles && ["DeviceRGB", "RGB", "DeviceGray", "G", "DeviceCMYK", "CMYK"].includes(csName)) rgb = shadingComponentsToRgb(csName, comps);
    else {
      const color = yield { kind: "color", name: csName, components: comps, resources: activeResources };
      if (!color || !("kind" in color) || color.kind !== "color") throw new TypeError("Expected a resolved PDF color");
      rgb = color.value;
    }
    const [r, g, b] = rgb;
    return { r: kClamp(r), g: kClamp(g), b: kClamp(b), ...(params.overprint && (csName === "DeviceCMYK" || csName === "CMYK") ? { cmyk: comps.map(kClamp) } : {}) };
  };

  // ISO 32000-1 8.6.6.4/5: None suppresses painting, not path/text state.
  // Resolve only the names; alternate spaces and tint transforms are ignored.
  function* nonmarkingColorSpace(name: string, resources: PdfCosDict | undefined): EvaluationWork<boolean> {
    if (!resources || ["DeviceGray", "G", "DeviceRGB", "RGB", "DeviceCMYK", "CMYK", "Pattern"].includes(name)) return false;
    const spaces = yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(resources, "ColorSpace", true), undefined, true);
    const space = yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(spaces, name, true), true);
    if (!space) return false;
    const [familyNode, namesNode] = yield* evaluationArrayPrefix(space, 2);
    const family = yield* resolveEvaluationNode(familyNode);
    if (family?.kind !== "name" || (family.decoded !== "Separation" && family.decoded !== "DeviceN")) return false;
    const names = yield* resolveEvaluationNode(namesNode, true);
    if (family.decoded === "Separation") return names?.kind === "name" && names.decoded === "None";
    if (names?.kind !== "array" || (names.storedItems?.length ?? names.items.length) === 0) return false;
    let allNone = true;
    yield* visitEvaluationArray(names, function* (item) {
      const colorant = yield* resolveEvaluationNode(item);
      if (colorant?.kind !== "name" || colorant.decoded !== "None") allNone = false;
    });
    return allNone;
  }

  function* applyStateOperator(
    st: GraphicsState,
    operator: string,
    ops: readonly import("../ast.js").PdfCosNode[],
    activeResources: PdfCosDict | undefined,
    activeFonts: FontScope,
    depth: number
  ): EvaluationWork {
    const num = (i: number, fb = 0) => (ops[i]?.kind === "number" ? ops[i]!.value : fb);
    // Text-state parameters belong to graphics state, even outside BT/ET.
    // BT resets only the text matrices; q/Q save and restore these parameters.
    if (operator === "Tf") {
      st.fontName = ops[0]?.kind === "name" ? ops[0].decoded : "Helvetica";
      st.fontOverride = undefined;
      st.fontSize = num(1, 12);
    } else if (operator === "Tc") {
      st.charSpace = num(0);
    } else if (operator === "Tw") {
      st.wordSpace = num(0);
    } else if (operator === "Tz") {
      st.horizScale = num(0, 100);
    } else if (operator === "TL") {
      st.leading = num(0);
    } else if (operator === "Tr") {
      st.textRenderMode = num(0);
    } else if (operator === "Ts") {
      st.rise = num(0);
    } else if (operator === "cm") {
      const m: Matrix6 = [num(0, 1), num(1, 0), num(2, 0), num(3, 1), num(4, 0), num(5, 0)];
      st.ctm = multiplyMatrices(m, st.ctm);
    } else if (operator === "w") {
      st.strokeWidth = Math.max(0, num(0, 1));
    } else if (operator === "J") {
      const lc = Math.round(num(0, 0));
      if (lc === 0 || lc === 1 || lc === 2) st.lineCap = lc;
    } else if (operator === "j") {
      const lj = Math.round(num(0, 0));
      if (lj === 0 || lj === 1 || lj === 2) st.lineJoin = lj;
    } else if (operator === "M") {
      const ml = num(0, 10);
      if (ml > 0) st.miterLimit = ml;
    } else if (operator === "d") {
      const arrNode = ops[0]?.kind === "array" ? ops[0] : undefined;
      st.storedDash = undefined;
      if (arrNode && params.geometryStorage) {
        const reply = yield { kind: "dash-array", array: arrNode, storage: params.geometryStorage };
        if (!reply || !("kind" in reply) || reply.kind !== "dash-array") throw new TypeError("Expected stored dash pattern");
        st.storedDash = reply.value;
        st.dashArray = undefined;
        st.dashPhase = num(1, 0);
      } else if (arrNode) {
        const nums = arrNode.items
          .map((it) => (it.kind === "number" ? it.value : 0))
          .filter((v) => v >= 0);
        const sum = nums.reduce((a, b) => a + b, 0);
        st.dashArray = sum > 0 ? nums : undefined;
        st.dashPhase = num(1, 0);
      } else {
        st.dashArray = undefined;
        st.dashPhase = undefined;
      }
    } else if (operator === "sh" && activeResources && ops[0]?.kind === "name") {
      const shMap = yield* resolveEvaluationDict(dictGet(activeResources, "Shading"), ["Resources", "Shading"]);
      const source = shMap ? yield* lookupEvaluationDictionary(shMap, ops[0].decoded) : undefined;
      const shNode = yield* resolveEvaluationNode(source);
      const shDict = shNode?.kind === "dict" ? shNode : shNode?.kind === "stream" ? shNode.dict : undefined;
      const shStream = shNode?.kind === "stream" ? shNode : undefined;
      if (shDict) {
        const [originX, originY] = params.origin ?? [0, 0];
        const targetBox: [number, number, number, number] = st.clipRect ?? [originX, originY, originX + params.width, originY + params.height];
        const img = yield* shadingImage(source!, { kind: "shading", dict: shDict, matrix: st.ctm, bounds: targetBox, alpha: st.fillAlpha,
          name: "Shading_" + ops[0].decoded, clipRect: st.clipRect ? [...st.clipRect] : undefined, stream: shStream, blendMode: st.blendMode });
        if (img) yield* emit({ kind: "image", value: img });
      }
    } else if (operator === "g") {
      st.fillColorSpaceName = "DeviceGray";
      st.fillNonmarking = false;
      const v = num(0, 0);
      st.fillColor = yield* resolveScColorOperands("DeviceGray", [cosNumber(v)], activeResources);
      st.fillPatternName = undefined;
    } else if (operator === "G") {
      st.strokeColorSpaceName = "DeviceGray";
      st.strokeNonmarking = false;
      const v = num(0, 0);
      st.strokeColor = yield* resolveScColorOperands("DeviceGray", [cosNumber(v)], activeResources);
    } else if (operator === "cs") {
      if (ops[0]?.kind === "name") {
        st.fillColorSpaceName = ops[0].decoded;
        st.fillNonmarking = yield* nonmarkingColorSpace(ops[0].decoded, activeResources);
      }
    } else if (operator === "CS") {
      if (ops[0]?.kind === "name") {
        st.strokeColorSpaceName = ops[0].decoded;
        st.strokeNonmarking = yield* nonmarkingColorSpace(ops[0].decoded, activeResources);
      }
    } else if (operator === "rg" || operator === "sc" || operator === "scn") {
      if (operator === "rg") { st.fillColorSpaceName = "DeviceRGB"; st.fillNonmarking = false; }
      if (st.fillNonmarking) return;
      const lastOp = ops[ops.length - 1];
      if (operator === "scn" && lastOp?.kind === "name") {
        st.fillPatternName = lastOp.decoded;
        if (ops.length > 1) {
          st.fillColor = yield* resolveScColorOperands(st.fillColorSpaceName, ops.slice(0, -1), activeResources);
        }
      } else {
        st.fillPatternName = undefined;
        st.fillColor = yield* resolveScColorOperands(operator === "rg" ? "DeviceRGB" : st.fillColorSpaceName, ops, activeResources);
      }
    } else if (operator === "RG" || operator === "SC" || operator === "SCN") {
      if (operator === "RG") { st.strokeColorSpaceName = "DeviceRGB"; st.strokeNonmarking = false; }
      if (st.strokeNonmarking) return;
      st.strokeColor = yield* resolveScColorOperands(operator === "RG" ? "DeviceRGB" : st.strokeColorSpaceName, ops, activeResources);
    } else if (operator === "k") {
      st.fillColorSpaceName = "DeviceCMYK";
      st.fillNonmarking = false;
      st.fillColor = yield* resolveScColorOperands("DeviceCMYK", ops, activeResources);
      st.fillPatternName = undefined;
    } else if (operator === "K") {
      st.strokeColorSpaceName = "DeviceCMYK";
      st.strokeNonmarking = false;
      st.strokeColor = yield* resolveScColorOperands("DeviceCMYK", ops, activeResources);
    } else if (operator === "gs" && activeResources && (ops[0]?.kind === "name" || ops[0]?.kind === "dict")) {
      // Synthesized annotations carry their graphics state inline so generated
      // names cannot collide with page or appearance resource dictionaries.
      const extDict = ops[0].kind === "name" ? yield* resolveEvaluationDict(dictGet(activeResources, "ExtGState"), ["Resources", "ExtGState"]) : undefined;
      const gsDict = ops[0].kind === "dict" ? ops[0] : extDict ? yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(extDict, ops[0].decoded, true), ["Resources", "ExtGState", ops[0].decoded], true) : undefined;
      if (gsDict) {
        const strokeOP = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "OP"));
        const fillOP = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "op"));
        const mode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "OPM"));
        if (strokeOP?.kind === "boolean") { st.strokeOverprint = strokeOP.value; if (!fillOP) st.fillOverprint = strokeOP.value; }
        if (fillOP?.kind === "boolean") st.fillOverprint = fillOP.value;
        if (mode?.kind === "number") st.overprintMode = mode.value;
        const transferValue = (yield* lookupEvaluationDictionary(gsDict, "TR2", true)) ?? (yield* lookupEvaluationDictionary(gsDict, "TR", true));
        if (transferValue) {
          const transfer = yield* resolveEvaluationNode(transferValue, true);
          if (transfer?.kind === "name" && (transfer.decoded === "Identity" || transfer.decoded === "Default")) st.transferMaps = undefined;
          else {
            const functions: PdfCosNode[] = [];
            if (transfer?.kind === "array") {
              // The array visitor uses the evaluation generator contract even for leaf references.
              // eslint-disable-next-line require-yield
              yield* visitEvaluationArray(transfer, function* (node) {
                if (functions.length === 4) throw new PdfError("E_PARSE", "PDF color transfer array must contain four functions");
                functions.push(node);
              });
              if (functions.length !== 4) throw new PdfError("E_PARSE", "PDF color transfer array must contain four functions");
            } else if (transfer) functions.push(transferValue);
            else throw new PdfError("E_PARSE", "Missing PDF color transfer function");
            const result = yield { kind: "transfer-functions", functions };
            if (!result || !("kind" in result) || result.kind !== "transfer-functions") throw new TypeError("Expected PDF color transfer maps");
            st.transferMaps = result.value;
          }
        }
        const mask = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "SMask", true), false, undefined, true);
        if (mask?.kind === "name" && mask.decoded === "None") {
          st.softMask = undefined;
        } else if (mask?.kind === "dict") {
          const subtype = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(mask, "S"));
          const form = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(mask, "G", true), false, undefined, true);
          if (form?.kind === "stream" && subtype?.kind === "name" && (subtype.decoded === "Alpha" || subtype.decoded === "Luminosity")) {
            if (depth >= 8) throw new PdfError("E_LIMIT", "Soft-mask nesting exceeds the form depth limit");
            const parentOperations = capturedOperations;
            const parentInsideSoftMask = insideSoftMask;
            const savedTextState = { pendingTextClip, pendingStoredTextClip, hasTextClip, activeTm, activeTlm };
            const captured = params.geometryStorage ? new StoredOperationsWriter(params.geometryStorage, params.geometrySignal) : [] as PdfPaintOperation[];
            capturedOperations = captured;
            insideSoftMask = true;
            // PDF.js beginGroup resets these three transparency parameters.
            // Outer clipping is applied to the eventual paint, not twice to
            // both its mask and its coverage at antialiased boundaries.
            const maskState = { ...st, softMask: undefined, fillAlpha: 1, strokeAlpha: 1, blendMode: "Normal" };
            delete maskState.clipPaths;
            delete maskState.storedClipPaths;
            delete maskState.clipImages;
            delete maskState.clipRect;
            stateStack.push(maskState);
            let bounds: PdfRect | undefined;
            try {
              bounds = yield* paintForm(form, activeResources, activeFonts, depth, undefined, undefined, true);
            } finally {
              stateStack.pop();
              capturedOperations = parentOperations;
              insideSoftMask = parentInsideSoftMask;
              ({ pendingTextClip, pendingStoredTextClip, hasTextClip, activeTm, activeTlm } = savedTextState);
            }
            const parameters = yield { kind: "mask-parameters", mask, form, resources: activeResources };
            if (!parameters || !("kind" in parameters) || parameters.kind !== "mask-parameters") throw new TypeError("Expected PDF soft-mask parameters");
            st.softMask = { ...(params.geometryStorage ? {retainedId: maskIdentity++} : {}), subtype: subtype.decoded, bounds, operations: captured instanceof StoredOperationsWriter ? [] : captured, ...(captured instanceof StoredOperationsWriter ? {storedOperations:captured.snapshot()} : {}), ...parameters.value };
          }
        }
        const bmValue = yield* lookupEvaluationDictionary(gsDict, "BM", true);
        if (bmValue) {
          const bmNode = yield* resolveEvaluationNode(bmValue, true);
          if (!bmNode) throw new PdfError("E_PARSE", "Invalid PDF blend mode");
          let selected: string | undefined;
          const selectBlend = function* (candidate: PdfCosNode): EvaluationWork<void> {
            if (selected) return;
            const name = yield* resolveEvaluationNode(candidate);
            if (name?.kind !== "name") throw new PdfError("E_PARSE", "Invalid PDF blend mode");
            if (["Normal", "Compatible", "Multiply", "Screen", "Overlay", "Darken", "Lighten",
              "ColorDodge", "ColorBurn", "HardLight", "SoftLight", "Difference", "Exclusion",
              "Hue", "Saturation", "Color", "Luminosity"].includes(name.decoded)) {
              selected = name.decoded === "Compatible" ? "Normal" : name.decoded;
            }
          };
          if (bmNode.kind === "array") {
            yield* visitEvaluationArray(bmNode, selectBlend);
            selected ??= "Normal";
          } else yield* selectBlend(bmNode);
          if (!selected) throw new PdfError("E_CAPABILITY", "Unsupported PDF blend mode");
          st.blendMode = selected;
        }
        const caNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "ca", true), true);
        if (caNode?.kind === "number") st.fillAlpha = Math.max(0, Math.min(1, caNode.value));
        const CANode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "CA", true), true);
        if (CANode?.kind === "number") st.strokeAlpha = Math.max(0, Math.min(1, CANode.value));
        const lwNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "LW", true), true);
        if (lwNode?.kind === "number") st.strokeWidth = Math.max(0, lwNode.value);
        const lcNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "LC", true), true);
        if (lcNode?.kind === "number" && (lcNode.value === 0 || lcNode.value === 1 || lcNode.value === 2)) {
          st.lineCap = lcNode.value;
        }
        const ljNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "LJ", true), true);
        if (ljNode?.kind === "number" && (ljNode.value === 0 || ljNode.value === 1 || ljNode.value === 2)) {
          st.lineJoin = ljNode.value;
        }
        const mlNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(gsDict, "ML", true), true);
        if (mlNode?.kind === "number" && mlNode.value > 0) {
          st.miterLimit = mlNode.value;
        }
        const dArr = yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(gsDict, "D", true), true);
        if (dArr && (dArr.storedItems?.length ?? dArr.items.length) >= 2) {
          const pair = yield* evaluationArrayPrefix(dArr, 2);
          const patArr = yield* resolveEvaluationArray(pair[0], true);
          const phaseNode = yield* resolveEvaluationNode(pair[1]);
          if (patArr && params.geometryStorage) {
            const reply = yield { kind: "dash-array", array: patArr, storage: params.geometryStorage, resolveReferences: true };
            if (!reply || !("kind" in reply) || reply.kind !== "dash-array") throw new TypeError("Expected stored dash pattern");
            st.storedDash = reply.value;
            st.dashArray = undefined;
            st.dashPhase = phaseNode?.kind === "number" ? phaseNode.value : 0;
          } else if (patArr) {
            st.storedDash = undefined;
            const dashArray: number[] = [];
            for (const item of patArr.items) {
              const resolved = yield* resolveEvaluationNode(item);
              const value = resolved?.kind === "number" ? resolved.value : 0;
              if (value >= 0) dashArray.push(value);
            }
            st.dashArray = dashArray.some(value => value > 0) ? dashArray : undefined;
            st.dashPhase = phaseNode?.kind === "number" ? phaseNode.value : 0;
          }
        }
        const fontArr = yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(gsDict, "Font", true), true);
        if (fontArr && (fontArr.storedItems?.length ?? fontArr.items.length) >= 2) {
          const pair = yield* evaluationArrayPrefix(fontArr, 2);
          const fSizeNode = yield* resolveEvaluationNode(pair[1]);
          if (fSizeNode?.kind === "number") st.fontSize = fSizeNode.value;
          const gsFontKey = `__ExtGS_Font_${ops[0].kind === "name" ? ops[0].decoded : "inline"}`;
          const gsFontResources: PdfCosDict = {
            kind: "dict",
            entries: [
              {
                key: { kind: "name", decoded: "Font", rawBytes: new Uint8Array(0) },
                value: {
                  kind: "dict",
                  entries: [
                    {
                      key: { kind: "name", decoded: gsFontKey, rawBytes: new Uint8Array(0) },
                      value: pair[0]!,
                    },
                  ],
                },
              },
            ],
          };
          const resolvedGsFont = yield* selectedFont([gsFontResources], gsFontKey);
          if (resolvedGsFont) {
            st.fontOverride = gsFontResources;
            st.fontName = gsFontKey;
          }
        }
      }
    }
  };

  let pendingTextClip: PdfPathSegment[] = [];
  let pendingStoredTextClip: StoredPathWriter | undefined;
  let hasTextClip = false;
  let activeTm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let activeTlm: Matrix6 = [1, 0, 0, 1, 0, 0];

  function* paintImage(
    image: PdfEvaluatedImage,
    patternMask: boolean,
    resources: PdfCosDict | undefined,
    activeFonts: FontScope,
    depth: number
  ): EvaluationWork {
    if (!patternMask) {
      yield* emit({ kind: "image", value: image });
      return;
    }
    const st = curState();
    // Like PDF.js _createMaskCanvas: paint at page resolution, then apply the
    // transformed stencil alpha. A one-pixel mask must not flatten a gradient.
    stateStack.push({ ...st, clipImages: [...(st.clipImages ?? []), image] });
    yield* walkNodes([{ kind: "path-op", paint: "f", segments: [
      { kind: "rect", x: 0, y: 0, width: 1, height: 1 },
    ] }], undefined, undefined, resources, activeFonts, depth);
    stateStack.pop();
  };

  function* paintPattern(
    segments: PdfPathSegment[],
    fillRule: "nonzero" | "evenodd",
    resources: PdfCosDict | undefined,
    activeFonts: FontScope,
    depth: number,
    mcid?: number,
    actualText?: string | PdfStoredBytes,
    storedSegments?: PdfStoredPath,
    actualTextSpan?: number
  ): EvaluationWork<boolean> {
    const st = curState();
    if (!st.fillPatternName || !resources) return false;
    if (depth >= 8) throw new PdfError("E_LIMIT", "Pattern nesting exceeds the form depth limit");
    const patterns = yield* resolveEvaluationDict(dictGet(resources, "Pattern"), ["Resources", "Pattern"]);
    const pattern = patterns && (yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(patterns, st.fillPatternName)));
    const dict = pattern?.kind === "stream" ? pattern.dict : pattern?.kind === "dict" ? pattern : undefined;
    if (!dict) return false;
    const nums = function* (key: string, fallback: number[]): EvaluationWork<number[]> {
      const array = yield* resolveEvaluationArray(dictGet(dict, key));
      if (!array) return fallback;
      const values: number[] = [];
      for (const [i, item] of array.items.entries()) {
        const value = yield* resolveEvaluationNode(item);
        values.push(value?.kind === "number" ? value.value : fallback[i] ?? 0);
      }
      return values;
    };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const include = (x: number, y: number) => {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    };
    for (const segment of segments) {
      if (segment.kind === "close") continue;
      include(segment.x, segment.y);
      if (segment.kind === "cubic") { include(segment.x1, segment.y1); include(segment.x2, segment.y2); }
      if (segment.kind === "rect") include(segment.x + segment.width, segment.y + segment.height);
    }
    if (storedSegments) [x0, y0, x1, y1] = storedSegments.bounds;
    const [originX, originY] = params.origin ?? [0, 0];
    const clip = st.clipRect ?? [originX, originY, originX + params.width, originY + params.height];
    const bounds: [number, number, number, number] = [Math.max(x0, clip[0]!), Math.max(y0, clip[1]!), Math.min(x1, clip[2]!), Math.min(y1, clip[3]!)];
    if (!(bounds[2] > bounds[0] && bounds[3] > bounds[1])) return true;
    // PDFBox TilingPaint / PageDrawer: pattern coordinates start at the
    // containing stream's initial matrix, independently of the text matrix.
    const matrix = multiplyMatrices((yield* nums("Matrix", [1, 0, 0, 1, 0, 0])) as Matrix6, st.initialCtm);
    const type = yield* resolveEvaluationNode(dictGet(dict, "PatternType"));
    const patternState = { ...st, clipRect: bounds };
    yield* appendClip(patternState, {segments, fillRule, ...(storedSegments ? {storedSegments} : {})});
    stateStack.push(patternState);
    try {
      if (type?.kind === "number" && type.value === 2) {
        const source = dictGet(dict, "Shading");
        const shading = yield* resolveEvaluationNode(source);
        const shadingDict = shading?.kind === "stream" ? shading.dict : shading?.kind === "dict" ? shading : undefined;
        if (!shadingDict) return false;
        const image = yield* shadingImage(source!, { kind: "shading", dict: shadingDict, matrix, bounds, alpha: st.fillAlpha,
          name: "PatternShading_" + st.fillPatternName, clipRect: bounds, stream: shading?.kind === "stream" ? shading : undefined, blendMode: st.blendMode });
        if (image) yield* emit({ kind: "image", value: image });
        return !!image;
      }
      if (pattern?.kind !== "stream") return false;
      const xStepNode = yield* resolveEvaluationNode(dictGet(dict, "XStep"));
      const yStepNode = yield* resolveEvaluationNode(dictGet(dict, "YStep"));
      const xStep = xStepNode?.kind === "number" ? Math.abs(xStepNode.value) : 0;
      const yStep = yStepNode?.kind === "number" ? Math.abs(yStepNode.value) : 0;
      const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
      if (!xStep || !yStep || !determinant) return true;
      const inverse: Matrix6 = [matrix[3] / determinant, -matrix[1] / determinant, -matrix[2] / determinant,
        matrix[0] / determinant, (matrix[2] * matrix[5] - matrix[3] * matrix[4]) / determinant,
        (matrix[1] * matrix[4] - matrix[0] * matrix[5]) / determinant];
      const corners = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[2], bounds[3]], [bounds[0], bounds[3]]]
        .map(([x, y]) => transformPoint(inverse, x!, y!));
      const box = yield* nums("BBox", [0, 0, xStep, yStep]);
      const ix0 = Math.floor((Math.min(...corners.map(p => p[0])) - box[2]!) / xStep) + 1;
      const ix1 = Math.ceil((Math.max(...corners.map(p => p[0])) - box[0]!) / xStep) - 1;
      const iy0 = Math.floor((Math.min(...corners.map(p => p[1])) - box[3]!) / yStep) + 1;
      const iy1 = Math.ceil((Math.max(...corners.map(p => p[1])) - box[1]!) / yStep) - 1;
      if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) > 20000) throw new PdfError("E_LIMIT", "Pattern tile count exceeds 20000");
      const nodes = { stream: pattern };
      const patternResources = (yield* resolveEvaluationDict(dictGet(dict, "Resources"), ["Resources"])) ?? resources;
      const patternFonts: FontScope = [patternResources, ...activeFonts];
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const tileCtm = multiplyMatrices([1, 0, 0, 1, ix * xStep, iy * yStep], matrix);
          const points = [[box[0]!, box[1]!], [box[2]!, box[1]!], [box[2]!, box[3]!], [box[0]!, box[3]!]]
            .map(([x, y]) => transformPoint(tileCtm, x!, y!));
          const tileClip: PdfPathSegment[] = [
            ...points.map(([x, y], i) => ({ kind: i === 0 ? "move" as const : "line" as const, x, y })), { kind: "close" },
          ];
          const tileState = { ...curState(), fillPatternName: undefined, ctm: tileCtm, initialCtm: tileCtm };
          yield* appendClip(tileState, tileClip); stateStack.push(tileState);
          try { yield* walkNodes({ ...nodes }, mcid, actualText, patternResources, patternFonts, depth + 1, undefined, actualTextSpan); }
          finally { stateStack.pop(); }
        }
      }
      return true;
    } finally { stateStack.pop(); }
  };

  function* paintForm(
    form: PdfCosStream,
    activeResources: PdfCosDict | undefined,
    activeFonts: FontScope,
    depth: number,
    mcid?: number,
    actualText?: string | PdfStoredBytes,
    maskGroup = false,
    actualTextSpan?: number,
    invocation?: Extract<PdfContentNode, { kind: "xobject" }>
  ): EvaluationWork<PdfRect | undefined> {
    const st = curState();
    const group = yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(form.dict, "Group", true), undefined, true);
    const groupType = group ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(group, "S")) : undefined;
    const isolation = group ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(group, "I")) : undefined;
    const isolated = isolation?.kind === "boolean" && isolation.value;
    const knockoutNode = group ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(group, "K")) : undefined;
    const knockout = knockoutNode?.kind === "boolean" && knockoutNode.value;
    // PDF.js beginGroup: ordinary non-isolated
    // Forms paint directly, retaining inherited state. Group effects instead
    // apply once to the finished Form, after resetting its inner paint state.
    const compositeGroup = !maskGroup && groupType?.kind === "name" && groupType.decoded === "Transparency" &&
      (isolated || knockout || st.fillAlpha !== 1 || !!st.softMask || (!!st.blendMode && st.blendMode !== "Normal" && st.blendMode !== "Compatible"));
    const formNodes = { stream: form };
    const formResDict = (yield* resolveEvaluationDict(yield* lookupEvaluationDictionary(form.dict, "Resources"), ["Resources"])) ?? activeResources;
    const formFonts: FontScope = [formResDict, ...activeFonts];
    let nextCtm: Matrix6 = [...st.ctm] as Matrix6;
    const matArr = yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(form.dict, "Matrix", true), true);
    if (matArr && (matArr.storedItems?.length ?? matArr.items.length) >= 6) {
      const items = yield* evaluationArrayPrefix(matArr, 6);
      function* mn(idx: number, fb = 0): EvaluationWork<number> {
        const resolved = yield* resolveEvaluationNode(items[idx]);
        return resolved?.kind === "number" ? resolved.value : fb;
      };
      const formMat: Matrix6 = [(yield* mn(0, 1)), (yield* mn(1, 0)), (yield* mn(2, 0)), (yield* mn(3, 1)), (yield* mn(4, 0)), (yield* mn(5, 0))];
      nextCtm = multiplyMatrices(formMat, nextCtm);
    }
    let nextClip = !compositeGroup && st.clipRect ? ([...st.clipRect] as [number, number, number, number]) : undefined;
    let formClip: PdfClipPath | undefined;
    let bounds: PdfRect | undefined;
    const bboxArr = yield* resolveEvaluationArray(yield* lookupEvaluationDictionary(form.dict, "BBox", true), true);
    if (bboxArr && (bboxArr.storedItems?.length ?? bboxArr.items.length) >= 4) {
      const items = yield* evaluationArrayPrefix(bboxArr, 4);
      function* bn(idx: number, fb = 0): EvaluationWork<number> {
        const resolved = yield* resolveEvaluationNode(items[idx]);
        return resolved?.kind === "number" ? resolved.value : fb;
      };
      const bx0 = (yield* bn(0, 0)), by0 = (yield* bn(1, 0)), bx1 = (yield* bn(2, 0)), by1 = (yield* bn(3, 0));
      const pts = [
        transformPoint(nextCtm, bx0, by0),
        transformPoint(nextCtm, bx1, by0),
        transformPoint(nextCtm, bx1, by1),
        transformPoint(nextCtm, bx0, by1),
      ];
      formClip = [
        ...pts.map(([x, y], index) => ({ kind: index === 0 ? "move" as const : "line" as const, x: x!, y: y! })),
        { kind: "close" },
      ];
      const fMinX = Math.min(...pts.map(p => p[0]));
      const fMinY = Math.min(...pts.map(p => p[1]));
      const fMaxX = Math.max(...pts.map(p => p[0]));
      const fMaxY = Math.max(...pts.map(p => p[1]));
      bounds = [fMinX, fMinY, fMaxX, fMaxY];
      if (fMaxX > fMinX && fMaxY > fMinY) {
        nextClip = nextClip
          ? [
              Math.max(nextClip[0], fMinX),
              Math.max(nextClip[1], fMinY),
              Math.min(nextClip[2], fMaxX),
              Math.min(nextClip[3], fMaxY),
            ]
          : [fMinX, fMinY, fMaxX, fMaxY];
      }
    }
    const parentOperations = capturedOperations;
    const children = params.geometryStorage ? new StoredOperationsWriter(params.geometryStorage, params.geometrySignal) : [] as PdfPaintOperation[];
    const nextState = { ...st, ctm: nextCtm, initialCtm: nextCtm };
    if (compositeGroup) {
      capturedOperations = children;
      nextState.fillAlpha = nextState.strokeAlpha = 1;
      nextState.blendMode = "Normal";
      nextState.softMask = undefined;
      delete nextState.clipImages;
      delete nextState.clipPaths;
      delete nextState.storedClipPaths;
      delete nextState.clipRect;
    }
    if (nextClip) nextState.clipRect = nextClip;
    if (formClip) yield* appendClip(nextState, formClip);
    stateStack.push(nextState);
    try {
      const nodes = invocation && params.onFormContent
        ? params.onFormContent(invocation, form, formResDict, nextCtm)
        : formNodes;
      yield* walkNodes(nodes, mcid, actualText, formResDict, formFonts, depth + 1, undefined, actualTextSpan);
    } finally {
      stateStack.pop();
      capturedOperations = parentOperations;
    }
    if (compositeGroup) yield* emit({ kind: "group", value: { operations: children instanceof StoredOperationsWriter ? [] : children, ...(children instanceof StoredOperationsWriter ? {storedOperations:children.snapshot()} : {}), alpha: st.fillAlpha, isolated, knockout, bboxClip: formClip, blendMode: st.blendMode, clipRect: st.clipRect } });
    return bounds;
  };

  function* markedContext(node: Extract<PdfContentNode, { kind: "marked-content" }>,
    mcid: number | undefined, actualText: string | PdfStoredBytes | undefined, activeResources: PdfCosDict | undefined, actualTextSpan: number | undefined
  ): EvaluationWork<{ mcid: number | undefined; actualText: string | PdfStoredBytes | undefined; actualTextSpan: number | undefined } | undefined> {
    let resolvedMcid = node.mcid;
    let resolvedActualText: string | PdfStoredBytes | undefined = node.actualText ?? node.storedActualText;
    if (typeof node.properties === "string" && activeResources) {
      const propsMap = yield* resolveEvaluationDict(dictGet(activeResources, "Properties"), ["Resources", "Properties"]);
      const propRefOrNode = yield* lookupEvaluationDictionary(propsMap, node.properties);
      if (propRefOrNode) {
        const propDict = yield* resolveEvaluationDict(propRefOrNode);
        const propType = propDict ? yield* resolveEvaluationNode(dictGet(propDict, "Type")) : undefined;
        const isOcTag =
          node.tag === "OC" ||
          (propType?.kind === "name" && (propType.decoded === "OCG" || propType.decoded === "OCMD"));
        if (isOcTag && !(yield* optionalContentVisibilitySteps(propRefOrNode))) {
          return undefined;
        }
        if (propDict) {
          if (resolvedActualText === undefined) {
            const at = yield* resolveEvaluationNode(dictGet(propDict, "ActualText"), false, ["ActualText"]);
            if (at?.kind === "string") resolvedActualText = at.storedBytes ?? decodePdfString(at);
          }
          if (resolvedMcid === undefined) {
            const mc = yield* resolveEvaluationNode(dictGet(propDict, "MCID"));
            if (mc?.kind === "number") resolvedMcid = mc.value;
          }
        }
      }
    }
    if (resolvedActualText !== undefined) {
      // The buffered parser splits one tag across q/Q boundaries. Those
      // fragments share a scope; streamed Form invocations enter fresh tags.
      actualTextSpan = node.scope ? actualTextScopes.get(node.scope) : undefined;
      if (actualTextSpan === undefined) {
        actualTextSpan = ++actualTextSequence;
        if (node.scope) actualTextScopes.set(node.scope, actualTextSpan);
      }
    }
    return { mcid: resolvedMcid ?? mcid, actualText: resolvedActualText ?? actualText, actualTextSpan };
  }

  function* walkNodes(
    nodes: Iterable<PdfContentEvent> | PdfEvaluationContentSource | undefined,
    mcid?: number,
    actualText?: string | PdfStoredBytes,
    activeResources: PdfCosDict | undefined = params.resourcesDict,
    activeFonts: FontScope = fonts,
    depth = 0,
    initialNode?: PdfContentEvent,
    actualTextSpan?: number
  ): EvaluationWork {
    const graphics: EvaluationFrame[] = [], marked: EvaluationFrame[] = [];
    const resourceScopes: Array<{ resources: PdfCosDict | undefined; fonts: FontScope }> = [];
    const storedGraphics = params.geometryStorage ? new StoredMetadataStack<EvaluationFrame>(params.geometryStorage,params.geometrySignal) : undefined;
    const storedMarked = params.geometryStorage ? new StoredMetadataStack<EvaluationFrame>(params.geometryStorage,params.geometrySignal) : undefined;
    function* popGroup(groups: EvaluationFrame[], storedGroups: StoredMetadataStack<EvaluationFrame> | undefined):EvaluationWork<EvaluationFrame|undefined>{
      if(!storedGroups)return groups.pop();
      const reply=yield {kind:"frame-pop",stack:storedGroups};
      if(!reply||!("kind" in reply)||reply.kind!=="frame")throw new TypeError("Expected stored evaluation frame");
      return reply.value;
    }
    function restoreGroup(parent:EvaluationFrame):void{
      if (parent.resourceScope) {
        const scope = resourceScopes.pop()!;
        activeResources = scope.resources; activeFonts = scope.fonts;
      }
      if(parent.savedState)stateStack[stateStack.length-1]=parent.savedState;
      else if(parent.pushed)stateStack.pop();
    }
    let hidden = false;
    const source = nodes && "stream" in nodes ? nodes : undefined;
    const iterator = nodes && !("stream" in nodes) ? nodes[Symbol.iterator]() : undefined;
    let failed = false, exhausted = false;
    try {
    while (true) {
      const next = initialNode ? undefined : iterator?.next();
      if (next?.done) exhausted = true;
      const node = initialNode ?? (next ? (next.done ? undefined : next.value) : yield { kind: "node", ...(source ? { source } : {}) });
      initialNode = undefined;
      if (!node) break;
      if (!("kind" in node) || (node.kind === "dash-array" || node.kind === "frame" || node.kind === "stored-path" || node.kind === "stored-clips")) throw new TypeError("Expected a PDF content event");
      if (node.kind === "end-group") {
        if (node.groupKind === "graphics-group") {
          const parent = yield* popGroup(graphics, storedGraphics);
          if (parent) restoreGroup(parent);
        } else {
          const parent = yield* popGroup(marked, storedMarked);
          if (parent) ({ hidden, mcid, actualText, actualTextSpan } = parent);
        }
        continue;
      }
      if (node.kind === "begin-group") {
        const pushed = node.group.kind === "graphics-group";
        const groups = pushed ? graphics : marked;
        const storedGroups = pushed ? storedGraphics : storedMarked;
        const frame:EvaluationFrame={pushed,hidden,mcid,actualText,actualTextSpan,...(storedGroups&&pushed?{savedState:curState()}: {})};
        if (node.group.kind === "graphics-group" && node.group.resources) {
          frame.resourceScope = true;
          resourceScopes.push({ resources: activeResources, fonts: activeFonts });
          activeResources = node.group.resources;
          activeFonts = [activeResources];
        }
        if(storedGroups)yield {kind:"frame-push",stack:storedGroups,frame};else groups.push(frame);
        if (pushed) {
          const next={...curState(),ctm:[...curState().ctm] as Matrix6};
          if(storedGroups)stateStack[stateStack.length-1]=next;else stateStack.push(next);
        }
        else if (!hidden && node.group.kind === "marked-content") {
          const context = yield* markedContext(node.group, mcid, actualText, activeResources, actualTextSpan);
          if (context) ({ mcid, actualText, actualTextSpan } = context);
          else hidden = true;
        }
        continue;
      }
      if (hidden) continue;
      switch (node.kind) {
        case "graphics-group":
          stateStack.push({ ...curState(), ctm: [...curState().ctm] as Matrix6 });
          yield* walkNodes(node.ops, mcid, actualText, node.resources ?? activeResources, node.resources ? [node.resources] : activeFonts, depth, undefined, actualTextSpan);
          if (stateStack.length > 1) stateStack.pop();
          break;

        case "marked-content": {
          const context = yield* markedContext(node, mcid, actualText, activeResources, actualTextSpan);
          if (context) yield* walkNodes(node.children, context.mcid, context.actualText, activeResources, activeFonts, depth, undefined, context.actualTextSpan);
          break;
        }

        case "state-op": {
          yield* applyStateOperator(curState(), node.operator, node.operands, activeResources, activeFonts, depth);
          break;
        }

        case "path-op": {
          const st = curState();
          let storedSegments: PdfStoredPath | undefined;
          const transformedSegments: PdfPathSegment[] = [];
          const close = ["s", "b", "b*"].includes(node.paint);
          if (node.storedSegments) {
            const reply = yield {kind:"transform-path",path:node.storedSegments,matrix:st.ctm,close};
            if (!reply || !("kind" in reply) || reply.kind !== "stored-path") throw new TypeError("Expected transformed PDF path");
            storedSegments = reply;
          } else {
            for (const segment of node.segments) for (const transformed of transformPathSegment(segment, st.ctm)) transformedSegments.push(transformed);
            const last = transformedSegments[transformedSegments.length - 1];
            if (close && last && last.kind !== "close" && last.kind !== "rect") transformedSegments.push({kind:"close"});
          }

          const applyClip = function* (): EvaluationWork {
            if (!node.clip) return;
            yield* appendClip(st, {
              segments: transformedSegments,
              ...(storedSegments ? {storedSegments} : {}),
              fillRule: node.clip === "W*" ? "evenodd" : "nonzero",
            });
            let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
            for (const s of transformedSegments) {
              if (s.kind === "move" || s.kind === "line") {
                cMinX = Math.min(cMinX, s.x);
                cMinY = Math.min(cMinY, s.y);
                cMaxX = Math.max(cMaxX, s.x);
                cMaxY = Math.max(cMaxY, s.y);
              } else if (s.kind === "cubic") {
                cMinX = Math.min(cMinX, s.x1, s.x2, s.x);
                cMinY = Math.min(cMinY, s.y1, s.y2, s.y);
                cMaxX = Math.max(cMaxX, s.x1, s.x2, s.x);
                cMaxY = Math.max(cMaxY, s.y1, s.y2, s.y);
              } else if (s.kind === "rect") {
                cMinX = Math.min(cMinX, s.x);
                cMinY = Math.min(cMinY, s.y);
                cMaxX = Math.max(cMaxX, s.x + s.width);
                cMaxY = Math.max(cMaxY, s.y + s.height);
              }
            }
            if (storedSegments) [cMinX, cMinY, cMaxX, cMaxY] = storedSegments.bounds;
            if (Number.isFinite(cMinX) && Number.isFinite(cMinY)) {
              st.clipRect = st.clipRect
                ? [
                    Math.max(st.clipRect[0], cMinX),
                    Math.max(st.clipRect[1], cMinY),
                    Math.min(st.clipRect[2], cMaxX),
                    Math.min(st.clipRect[3], cMaxY),
                  ]
                : [cMinX, cMinY, cMaxX, cMaxY];
            }
          };

          // PDF.js consumePath installs W/W* only after the current paint.
          if (node.paint === "n") {
            yield* applyClip();
            break;
          }

          const isFill = !st.fillNonmarking && ["f", "F", "f*", "B", "B*", "b", "b*"].includes(node.paint);
          const isStroke = !st.strokeNonmarking && ["S", "s", "B", "B*", "b", "b*"].includes(node.paint);
          const evaluatedFillPattern = isFill && !!st.fillPatternName && (yield* paintPattern(transformedSegments,
            node.paint.includes("*") ? "evenodd" : "nonzero", activeResources, activeFonts, depth, mcid, actualText, storedSegments, actualTextSpan));
          if ((!isFill || evaluatedFillPattern) && !isStroke) {
            yield* applyClip();
            break;
          }
          const fillRule = node.paint.includes("*") ? "evenodd" : "nonzero";
          yield* emit({ kind: "path", value: {
            segments: transformedSegments,
              ...(storedSegments ? {storedSegments} : {}),
            fillColor: isFill && !evaluatedFillPattern ? st.fillColor : undefined,
            fillAlpha: isFill && !evaluatedFillPattern ? st.fillAlpha : undefined,
            strokeColor: isStroke ? st.strokeColor : undefined,
            strokeAlpha: isStroke ? st.strokeAlpha : undefined,
            strokeWidth: st.strokeWidth,
            ...(isStroke ? { strokeMatrix: [...st.ctm] as Matrix6 } : {}),
            ...(st.lineCap !== 0 ? { lineCap: st.lineCap } : {}),
            ...(st.lineJoin !== 0 ? { lineJoin: st.lineJoin } : {}),
            ...(st.miterLimit !== 10 ? { miterLimit: st.miterLimit } : {}),
            fillRule,
            ...(st.blendMode && st.blendMode !== "Normal" ? { blendMode: st.blendMode } : {}),
            ...(st.dashArray ? { dashArray: [...st.dashArray] } : {}),
            ...(st.storedDash ? { storedDash: st.storedDash } : {}),
            ...(st.dashPhase !== undefined ? { dashPhase: st.dashPhase } : {}),
            ...(st.clipRect ? { clipRect: [...st.clipRect] as [number, number, number, number] } : {}),
          } });
          yield* applyClip();
          break;
        }

        case "xobject": {
          const st = curState();
          if (activeResources) {
            const xobjDict = yield* resolveEvaluationDict(dictGet(activeResources, "XObject"), ["Resources", "XObject"]);
            const xobjNode = xobjDict ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(xobjDict, node.name, true), false, undefined, true) : undefined;
            if (xobjNode?.kind === "stream") {
              if (!(yield* optionalContentVisibilitySteps(yield* lookupEvaluationDictionary(xobjNode.dict, "OC")))) {
                break;
              }
              const subNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(xobjNode.dict, "Subtype"));
              const sub = subNode?.kind === "name" ? subNode.decoded : "";
              if (sub === "Image") {
                const maskNode = yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(xobjNode.dict, "ImageMask"));
                const patternMask = !!st.fillPatternName && maskNode?.kind === "boolean" && maskNode.value;
                if (params.skipImages && !patternMask) break;
                const imageResult = yield { kind: "image", matrix: st.ctm, stream: xobjNode, resources: activeResources,
                  fillColor: patternMask ? { r: 1, g: 1, b: 1, alpha: 1 } : { ...st.fillColor, alpha: st.fillAlpha } };
                if (!imageResult || !("kind" in imageResult) || imageResult.kind !== "decoded-image") throw new TypeError("Expected a decoded PDF image");
                const decoded = imageResult.image;
                yield* paintImage({
                  name: node.name,
                  matrix: [...st.ctm],
                  width: decoded.width,
                  height: decoded.height,
                  colorSpace: decoded.colorSpace,
                  bitsPerComponent: decoded.bitsPerComponent,
                  ...("rgba" in decoded ? {decodedRgba: decoded.rgba} : {storedRgba: decoded.storedRgba}),
                  ...(st.blendMode && st.blendMode !== "Normal" ? { blendMode: st.blendMode } : {}),
                  ...(st.clipRect ? { clipRect: [...st.clipRect] as [number, number, number, number] } : {}),
                }, patternMask, activeResources, activeFonts, depth);
              } else if (sub === "Form") {
                if (depth >= maxFormDepth) throw new PdfError("E_LIMIT", "PDF Form nesting limit exceeded");
                yield* paintForm(xobjNode, activeResources, activeFonts, depth, mcid, actualText, false, actualTextSpan, node);
              }
            }
          }
          break;
        }

        case "inline-image": {
          const st = curState();
          const maskEntry = dictGet(node.dict, "ImageMask") ?? dictGet(node.dict, "IM");
          const maskNode = maskEntry?.kind === "ref" ? yield* resolveEvaluationNode(maskEntry) : maskEntry;
          const patternMask = !!st.fillPatternName && maskNode?.kind === "boolean" && maskNode.value;
          if (params.skipImages && !patternMask) break;
          const imageResult = yield { kind: "inline-image", matrix: st.ctm, dict: node.dict, data: node.data, resources: activeResources,
            fillColor: patternMask ? { r: 1, g: 1, b: 1, alpha: 1 } : { ...st.fillColor, alpha: st.fillAlpha } };
          if (!imageResult || !("kind" in imageResult) || imageResult.kind !== "decoded-image") throw new TypeError("Expected a decoded inline PDF image");
          const decoded = imageResult.image;
          yield* paintImage({
            name: "InlineImage",
            matrix: [...st.ctm],
            width: decoded.width,
            height: decoded.height,
            colorSpace: decoded.colorSpace,
            bitsPerComponent: decoded.bitsPerComponent,
            ...("rgba" in decoded ? {decodedRgba: decoded.rgba} : {storedRgba: decoded.storedRgba}),
            ...(st.blendMode && st.blendMode !== "Normal" ? { blendMode: st.blendMode } : {}),
            ...(st.clipRect ? { clipRect: [...st.clipRect] as [number, number, number, number] } : {}),
          }, patternMask, activeResources, activeFonts, depth);
          break;
        }

        case "text-object": {
          const st = curState();
          if (!node.continuation) {
            pendingTextClip = [];
            pendingStoredTextClip = undefined;
            hasTextClip = false;
            activeTm = [1, 0, 0, 1, 0, 0];
            activeTlm = [1, 0, 0, 1, 0, 0];
          }
          let textShow = 0;
          let tm: Matrix6 = activeTm;
          let tlm: Matrix6 = activeTlm;

          function* emitTokenBytes(token: PdfCosString): EvaluationWork {
            const font = yield* selectedFont(st.fontOverride ? [st.fontOverride] : activeFonts, st.fontName);
            const disabledFont = params.useFreeType === false && font?.subtype !== "Type3";
            if (disabledFont) (params.onWarning ?? params.cosDoc?.onWarning)?.(`Couldn't create a font for '${font?.baseFont ?? st.fontName}'`);
            const decoded = token.storedBytes
              ? decodeStoredTextToken(token.storedBytes, font)
              : decodeFontCharacters(token.bytes, font);
            // Unresolved fonts use the same standard substitute for bounds and advances.
            const metrics = STANDARD_14_FONTS[normalizeStandard14FontName(font?.baseFont ?? st.fontName)];
            const fontAscent = font?.ascent ?? metrics.ascender / 1000;
            const fontDescent = font?.descent ?? metrics.descender / 1000;
            const scaleH = st.horizScale / 100;
            let byteOffset = 0;
            let decodedStep=decoded.next();
            while(!decodedStep.done){
              if(!("charCode" in decodedStep.value)){decodedStep=decoded.next(yield decodedStep.value);continue;}
              const item=decodedStep.value;decodedStep=decoded.next();
              // Type3 CharProcs ignore text rendering modes other than invisible (Tr3).
              if (!disabledFont && font?.subtype !== "Type3" && st.textRenderMode >= 4 && st.textRenderMode <= 7) hasTextClip = true;
              const totalMatrix = multiplyMatrices(tm, st.ctm);
              let advance1000 = font
                ? (yield* fontWidth(font, item.cid ?? item.charCode)) ?? font.defaultWidth
                : metrics.widthsByCode[item.charCode] ?? metrics.defaultWidth;
              const vertical = font?.verticalMetrics;
              let verticalAdvance = vertical?.advance ?? 0, originX = 0, originY = 0;
              if (vertical) {
                const cid = item.cid ?? item.charCode;
                const metrics = vertical.widths;
                verticalAdvance = (metrics ? yield* fontWidth(font!, cid, metrics[0]) : undefined) ?? vertical.advance;
                originX = -((metrics ? yield* fontWidth(font!, cid, metrics[1]) : undefined) ?? advance1000 / 2) * st.fontSize / 1000 * scaleH;
                originY = -((metrics ? yield* fontWidth(font!, cid, metrics[2]) : undefined) ?? vertical.originY) * st.fontSize / 1000;
              }
              if (disabledFont) {
                const spacing = st.charSpace + (item.isSpace ? st.wordSpace : 0);
                const advance = vertical ? verticalAdvance * st.fontSize / 1000 + spacing
                  : (advance1000 * st.fontSize / 1000 + spacing) * scaleH;
                tm = multiplyMatrices([1, 0, 0, 1, vertical ? 0 : advance, vertical ? advance : 0], tm);
                continue;
              }
              let evaluatedType3 = false;
              let glyphPaint: PdfEvaluatedPath | undefined;
              if (font?.subtype === "Type3" && font.charProcs && depth < 8) {
                let explicitName=font.glyphNames.get(item.charCode);
                if(font.storedEncoding){
                  const reply=yield {kind:"font-unicode",lookup:font.storedEncoding.glyphName,code:item.charCode};
                  if(!reply||!("kind" in reply)||reply.kind!=="resolved")throw new TypeError("Expected Type3 glyph name");
                  explicitName=reply.node?.kind==="name"?reply.node.decoded:undefined;
                }
                const gName = explicitName ?? item.unicode;
                const procNode = gName ? yield* resolveEvaluationNode(yield* lookupEvaluationDictionary(font.charProcs, gName)) : undefined;
                if (procNode?.kind === "stream") {
                  const fm: Matrix6 = font.fontMatrix ?? [0.001, 0, 0, 0.001, 0, 0];
                  const source = { stream: procNode };
                  const firstOp = yield { kind: "node", source };
                  if (firstOp && (!("kind" in firstOp) || (firstOp.kind === "dash-array" || firstOp.kind === "frame" || firstOp.kind === "stored-clips" || firstOp.kind === "stored-path" || firstOp.kind === "resolved" || firstOp.kind === "decoded-image" || firstOp.kind === "mask-parameters" || firstOp.kind === "transfer-functions" || firstOp.kind === "color" || firstOp.kind === "shading"))) throw new TypeError("Expected Type3 content event");
                  if ((yield* fontWidth(font,item.charCode)) === undefined) {
                    if (
                      firstOp?.kind === "state-op" &&
                      (firstOp.operator === "d0" || firstOp.operator === "d1") &&
                      firstOp.operands[0]?.kind === "number"
                    ) {
                      advance1000 = firstOp.operands[0].value * Math.hypot(fm[0], fm[1]) * 1000;
                    }
                  }
                  if (st.textRenderMode !== 3) {
                    const textSpaceMatrix = multiplyMatrices(
                      [st.fontSize * scaleH, 0, 0, st.fontSize, originX, st.rise + originY],
                      totalMatrix
                    );
                    const glyphCtm = multiplyMatrices(fm, textSpaceMatrix);
                    stateStack.push({ ...st, ctm: glyphCtm });
                    type3Depth++;
                    try {
                      if (firstOp) yield* walkNodes(
                        source,
                        mcid,
                        actualText,
                        font.fontResources ?? activeResources,
                        activeFonts,
                        depth + 1,
                        firstOp,
                        actualTextSpan
                      );
                    } finally { type3Depth--; stateStack.pop(); }
                    evaluatedType3 = true;
                  } else if (firstOp) yield { kind: "close-content", source };
                }
              } else if ((font?.embeddedTrueType || font?.storedTrueType || font?.embeddedCff || font?.standardOutlines) && st.textRenderMode !== 3) {
                const needsOutline = !params.skipGlyphOutlines || st.textRenderMode >= 4
                  || !!st.fillPatternName || type3Depth > 0 || insideSoftMask;
                let outlineUnicode = item.unicode;
                if (font.standardOutlines && font.subtype !== "Type0") {
                  // ToUnicode labels extracted text; simple-font Encoding selects the painted glyph.
                  outlineUnicode = font.differences.get(item.charCode) ?? decodeWinAnsiByte(item.charCode);
                  if (font.storedEncoding) {
                    const reply = yield { kind: "font-unicode", lookup: font.storedEncoding.unicode, code: item.charCode };
                    if (!reply || !("kind" in reply) || reply.kind !== "resolved") throw new TypeError("Expected font encoding label");
                    if (reply.node?.kind === "name") outlineUnicode = reply.node.decoded;
                  }
                }
                const cp = outlineUnicode.codePointAt(0);
                const cidFont = font.subtype === "Type0" && (font.embeddedTrueType ?? font.storedTrueType);
                if (needsOutline) evaluatedType3 = true; // An empty mapped glyph must not fall back to standard text.
                const glyphCode = item.cid ?? item.charCode;
                let glyphId = font.cidToGid ? font.cidToGid[glyphCode] ?? 0 : glyphCode;
                if(font.storedCidToGid){
                  const result=yield {kind:"cid-gid",map:font.storedCidToGid,code:glyphCode};
                  if(!result||!("kind" in result)||result.kind!=="resolved"||result.node?.kind!=="number")throw new TypeError("Expected a resolved CID glyph number");
                  glyphId=result.node.value;
                }
                const simpleGid = font.simpleToGid?.get(item.charCode) ?? 0;
                let glyphOutline: PdfPathSegment[] = [];
                let storedGlyph: PdfStoredPath | undefined;
                if (font.storedTrueType) {
                  const retained=font.storedTrueType;
                  const number=function*(operation:"id"|"width",code:number):EvaluationWork<number>{
                    const reply=yield {kind:"truetype-number",font:retained,operation,code};
                    if(!reply||!("kind" in reply)||reply.kind!=="resolved"||reply.node?.kind!=="number")throw new TypeError("Expected TrueType glyph number");
                    return reply.node.value;
                  };
                  const selected=cidFont?glyphId:font.simpleToGid?simpleGid:cp!==undefined?yield* number("id",cp):item.charCode;
                  if (needsOutline) {
                    if(!params.geometryStorage)throw new PdfError("E_CAPABILITY","Stored TrueType glyph requires caller geometry storage");
                    const reply=yield {kind:"truetype-path",font:retained,glyphId:selected,storage:params.geometryStorage};
                    if(!reply||!("kind" in reply)||reply.kind!=="stored-path")throw new TypeError("Expected stored TrueType glyph");
                    storedGlyph=reply;
                  }
                  if(!cidFont && (yield* fontWidth(font,item.charCode)) === undefined){
                    if(font.simpleToGid)advance1000=(yield* number("width",simpleGid))*1000/retained.unitsPerEm;
                    else if(cp!==undefined)advance1000=Math.round((yield* number("width",selected))*1000/retained.unitsPerEm);
                  }
                } else if (needsOutline) {
                  if (cidFont && font.embeddedTrueType) {
                    glyphOutline = font.embeddedTrueType.getGlyphOutlineByGid(glyphId);
                  } else if (font.simpleToGid && font.embeddedTrueType) {
                    glyphOutline = font.embeddedTrueType.getGlyphOutlineByGid(simpleGid);
                  } else if (font.embeddedCff) {
                    if (params.geometryStorage) {
                      const reply = yield { kind: "truetype-path", font: font.embeddedCff, glyphId: glyphCode, storage: params.geometryStorage };
                      if (!reply || !("kind" in reply) || reply.kind !== "stored-path") throw new TypeError("Expected stored CFF glyph");
                      storedGlyph = reply;
                    } else if ("getGlyphOutline" in font.embeddedCff) glyphOutline = font.embeddedCff.getGlyphOutline(glyphCode);
                    else throw new PdfError("E_CAPABILITY", "Source-backed CFF outlines require geometry storage");
                  } else if (cp !== undefined) {
                    glyphOutline = font.embeddedTrueType ? font.embeddedTrueType.getGlyphOutline(cp)
                      : font.standardOutlines!.getGlyphOutline(cp, !!font.verticalMetrics);
                  }
                }
                if (font.embeddedTrueType && !cidFont && (yield* fontWidth(font,item.charCode)) === undefined) {
                  const ttAdv = font.simpleToGid
                    ? font.embeddedTrueType.getAdvanceWidthUnits(simpleGid) * 1000 / font.embeddedTrueType.unitsPerEm
                    : cp !== undefined ? font.embeddedTrueType.getAdvanceWidth1000(cp) : undefined;
                  if (ttAdv !== undefined) advance1000 = ttAdv;
                }
                if (glyphOutline.length > 0 || storedGlyph?.count) {
                  // Fit substitute outlines to narrower PDF advances without changing
                  // text positions, embedded programs, or vertical glyph geometry.
                  const substituteWidth = font.standardOutlines && !vertical && cp !== undefined
                    ? font.standardOutlines.getAdvanceWidth1000(cp) : undefined;
                  const outlineScale = substituteWidth && advance1000 > 0 && advance1000 < substituteWidth
                    ? advance1000 / substituteWidth : 1;
                  const textSpaceMatrix = multiplyMatrices(
                    [st.fontSize * scaleH * outlineScale, 0, 0, st.fontSize, originX, st.rise + originY],
                    totalMatrix
                  );
                  const transformedGlyphSegs: PdfPathSegment[] = [];
                  let transformedStoredGlyph: PdfStoredPath | undefined;
                  if (storedGlyph) {
                    // Axis-aligned placements preserve exact control-point bounds.
                    // Retain the font outline once; apply each placement during replay.
                    if (textSpaceMatrix[1] === 0 && textSpaceMatrix[2] === 0 &&
                        textSpaceMatrix.every(Number.isFinite) && storedGlyph.bounds.every(Number.isFinite)) {
                      const [x0, y0] = transformPoint(textSpaceMatrix, storedGlyph.bounds[0], storedGlyph.bounds[1]);
                      const [x1, y1] = transformPoint(textSpaceMatrix, storedGlyph.bounds[2], storedGlyph.bounds[3]);
                      transformedStoredGlyph = { ...storedGlyph, matrix: textSpaceMatrix,
                        bounds: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] };
                    } else {
                      const reply = yield { kind: "transform-path", path: storedGlyph, matrix: textSpaceMatrix, close: false };
                      if (!reply || !("kind" in reply) || reply.kind !== "stored-path") throw new TypeError("Expected transformed font glyph");
                      transformedStoredGlyph = reply;
                    }
                  }
                  for (const seg of glyphOutline) {
                    if (seg.kind === "move") {
                      const [gx, gy] = transformPoint(textSpaceMatrix, seg.x, seg.y);
                      transformedGlyphSegs.push({ kind: "move", x: gx, y: gy });
                    } else if (seg.kind === "line") {
                      const [gx, gy] = transformPoint(textSpaceMatrix, seg.x, seg.y);
                      transformedGlyphSegs.push({ kind: "line", x: gx, y: gy });
                    } else if (seg.kind === "cubic") {
                      const [gx1, gy1] = transformPoint(textSpaceMatrix, seg.x1, seg.y1);
                      const [gx2, gy2] = transformPoint(textSpaceMatrix, seg.x2, seg.y2);
                      const [gx, gy] = transformPoint(textSpaceMatrix, seg.x, seg.y);
                      transformedGlyphSegs.push({ kind: "cubic", x1: gx1, y1: gy1, x2: gx2, y2: gy2, x: gx, y: gy });
                    } else {
                      transformedGlyphSegs.push(seg);
                    }
                  }
                  if (st.textRenderMode >= 4 && st.textRenderMode <= 7) {
                    if (params.geometryStorage) {
                      pendingStoredTextClip ??= new StoredPathWriter(params.geometryStorage, params.geometrySignal);
                      yield {kind:"path-append",writer:pendingStoredTextClip,segments:transformedGlyphSegs,...(transformedStoredGlyph?{storedSegments:transformedStoredGlyph}:{})};
                    } else pendingTextClip.push(...transformedGlyphSegs);
                  }
                  const isFillGlyph = !st.fillNonmarking && (st.textRenderMode === 0 || st.textRenderMode === 2 || st.textRenderMode === 4 || st.textRenderMode === 6);
                  const isStrokeGlyph = !st.strokeNonmarking && (st.textRenderMode === 1 || st.textRenderMode === 2 || st.textRenderMode === 5 || st.textRenderMode === 6);
                  const patterned = isFillGlyph && !!st.fillPatternName && (yield* paintPattern(transformedGlyphSegs, "nonzero",
                    activeResources, activeFonts, depth, mcid, actualText, transformedStoredGlyph, actualTextSpan));
                  const paint: PdfEvaluatedPath = {
                    segments: transformedGlyphSegs,
                    ...(transformedStoredGlyph?{storedSegments:transformedStoredGlyph}:{}),
                    fillColor: isFillGlyph && !patterned ? st.fillColor : undefined,
                    fillAlpha: isFillGlyph && !patterned ? st.fillAlpha : undefined,
                    strokeColor: isStrokeGlyph ? st.strokeColor : undefined,
                    strokeAlpha: isStrokeGlyph ? st.strokeAlpha : undefined,
                    strokeWidth: isStrokeGlyph ? st.strokeWidth : 0,
                    ...(isStrokeGlyph ? {
                      strokeMatrix: [...st.ctm] as Matrix6,
                      lineCap: st.lineCap,
                      lineJoin: st.lineJoin,
                      miterLimit: st.miterLimit,
                      ...(st.dashArray ? { dashArray: [...st.dashArray] } : {}),
                      ...(st.storedDash ? { storedDash: st.storedDash } : {}),
                      ...(st.dashPhase !== undefined ? { dashPhase: st.dashPhase } : {}),
                    } : {}),
                    fillRule: "nonzero",
                    ...(st.blendMode && st.blendMode !== "Normal" ? { blendMode: st.blendMode } : {}),
                    ...(st.clipRect ? { clipRect: [...st.clipRect] as [number, number, number, number] } : {}),
                  };
                  glyphPaint = paint;
                  evaluatedType3 = false;
                }
              }
              const spacing = st.charSpace + (item.isSpace ? st.wordSpace : 0);
              const advUser = vertical ? verticalAdvance * st.fontSize / 1000 + spacing
                : (advance1000 * st.fontSize / 1000 + spacing) * scaleH;
              if (params.glyphsAsPaths && !params.onTextGlyph && glyphPaint) {
                yield* emit({ kind: "path", glyphOutline: true, value: glyphPaint });
                tm = multiplyMatrices([1, 0, 0, 1, vertical ? 0 : advUser, vertical ? advUser : 0], tm);
                continue;
              }
              const [px, py] = [totalMatrix[4], totalMatrix[5] + st.rise];
              const effectiveFontSize = st.fontSize * Math.hypot(totalMatrix[0], totalMatrix[1]);
              // Vertical advance is independent of DW and horizontal scaling.
              const [nextX, nextY] = transformPoint(totalMatrix,
                font?.type3TextScale !== undefined ? advUser : advance1000 * st.fontSize / 1000 * scaleH, 0);
              // Text rise moves the glyph without changing its baseline advance.
              const glyphWidth = vertical
                ? Math.abs(verticalAdvance * st.fontSize / 1000) * Math.hypot(totalMatrix[2], totalMatrix[3])
                : Math.hypot(nextX - px, nextY - totalMatrix[5]);
              // Type3 extraction metrics use the estimated text size, as word
              // ordering does. Glyph painting keeps the original font matrix.
              const verticalFontSize = st.fontSize * Math.hypot(totalMatrix[2], totalMatrix[3]) * (font?.type3TextScale ?? 1);
              // Preserve the signed baseline advance; Tz does not reflect the vertical metrics.
              const advanceX = nextX - px, advanceY = nextY - totalMatrix[5];
              let bbox: [number, number, number, number] = [px + Math.min(0, advanceX), py + verticalFontSize * fontDescent,
                px + Math.max(0, advanceX), py + verticalFontSize * fontAscent];
              if (!vertical && (totalMatrix[1] !== 0 || totalMatrix[0] < 0)) {
                // Keep font metrics perpendicular to the Latin baseline, including
                // independent vertical scaling and the vertical basis's orientation.
                // Shear does not shift the baseline.
                const baselineScale = Math.hypot(totalMatrix[0], totalMatrix[1]);
                const dx = totalMatrix[0] / baselineScale, dy = totalMatrix[1] / baselineScale;
                const reflected = totalMatrix[0] * totalMatrix[3] - totalMatrix[1] * totalMatrix[2] < 0;
                const metricScale = reflected ? -verticalFontSize : verticalFontSize;
                const descent = metricScale * fontDescent;
                const ascent = metricScale * fontAscent;
                const x0 = px - dy * descent, x1 = px - dy * ascent;
                const y0 = py + dx * descent, y1 = py + dx * ascent;
                bbox = [Math.min(x0, x1) + Math.min(0, advanceX), Math.min(y0, y1) + Math.min(0, advanceY),
                  Math.max(x0, x1) + Math.max(0, advanceX), Math.max(y0, y1) + Math.max(0, advanceY)];
              }
              if (vertical) {
                const x0 = originX, x1 = originX + advance1000 * st.fontSize / 1000 * scaleH;
                const y0 = originY + st.rise + st.fontSize * fontDescent;
                const y1 = originY + st.rise + st.fontSize * fontAscent;
                const corners = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(([x, y]) => transformPoint(totalMatrix, x!, y!));
                bbox = [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))];
              }
              params.onTextGlyph?.(token, byteOffset, item.byteLength, bbox,
                -(vertical ? verticalAdvance : advance1000) - (st.fontSize === 0 ? 0 : spacing * 1000 / st.fontSize));
              byteOffset += item.byteLength;
              yield* emit({ kind: "glyph", value: {
                // Empty or separately painted glyphs must not use fallback outlines,
                // but their PDF rendering mode still determines text visibility.
                ...(glyphPaint ? { outline: glyphPaint } : evaluatedType3 ? { outline: { segments: [], strokeWidth: 0 } } : {}),
                textShow,
                charCode: item.charCode,
                unicode: item.unicode,
                fontName: font?.baseFont ?? st.fontName,
                fontSize: effectiveFontSize,
                ...(font?.type3TextScale !== undefined ? { type3HtmlFontSize: effectiveFontSize * (font.type3HtmlScale ?? 1), type3FontSize: effectiveFontSize * font.type3TextScale, type3AdvanceWidth: ((advance1000 / 1000 * (font.type3WidthScale ?? 1) * st.fontSize) + st.charSpace + (item.isSpace ? st.wordSpace : 0)) * scaleH * Math.hypot(totalMatrix[0], totalMatrix[1]) } : {}),
                bbox,
                ...(vertical ? { vertical: true } : {}),
                baselineY: py,
                advanceWidth: glyphWidth,
                matrix: totalMatrix,
                color: st.textRenderMode === 1 ? st.strokeColor : st.fillColor,
                ...(st.textRenderMode !== 0 ? { renderMode: st.textRenderMode } : {}),
                ...(st.blendMode && st.blendMode !== "Normal" ? { blendMode: st.blendMode } : {}),
                ...(st.clipRect ? { clipRect: [...st.clipRect] as [number, number, number, number] } : {}),
                mcid,
                ...(actualTextSpan !== undefined ? { actualTextSpan } : {}),
                ...(typeof actualText === "string" ? { actualText } : actualText ? { storedActualText: actualText } : {}),
              } });
              tm = multiplyMatrices([1, 0, 0, 1, vertical ? 0 : advUser, vertical ? advUser : 0], tm);
            }
          };

          for (const cmd of node.commands) {
            switch (cmd.kind) {
              case "font":
                st.fontName = cmd.fontName;
                st.fontOverride = undefined;
                st.fontSize = cmd.size;
                break;
              case "matrix":
                tm = [...cmd.matrix] as Matrix6;
                tlm = [...cmd.matrix] as Matrix6;
                break;
              case "move":
                if (cmd.setLeading) st.leading = -cmd.ty;
                tlm = multiplyMatrices([1, 0, 0, 1, cmd.tx, cmd.ty], tlm);
                tm = [...tlm] as Matrix6;
                break;
              case "next-line":
                tlm = multiplyMatrices([1, 0, 0, 1, 0, -st.leading], tlm);
                tm = [...tlm] as Matrix6;
                break;
              case "leading":
                st.leading = cmd.leading;
                break;
              case "char-spacing":
                st.charSpace = cmd.charSpace;
                break;
              case "word-spacing":
                st.wordSpace = cmd.wordSpace;
                break;
              case "horiz-scaling":
                st.horizScale = cmd.scalePercent;
                break;
              case "rise":
                st.rise = cmd.rise;
                break;
              case "render-mode":
                st.textRenderMode = cmd.mode;
                break;
              case "state-op":
                yield* applyStateOperator(st, cmd.operator, cmd.operands, activeResources, activeFonts, depth);
                break;
              case "show-text":
                textShow = ++textShowSequence;
                yield* emitTokenBytes(cmd.token);
                break;
              case "show-text-array": {
                textShow = ++textShowSequence;
                const items = textArrayItems(cmd);
                let item = items.next();
                while (!item.done) {
                  const part = item.value;
                  if (part.kind === "array-item") { item = items.next(yield part); continue; }
                  if (part.kind !== "string" && part.kind !== "number") throw new TypeError("Expected text array item");
                  if (part.kind === "string") {
                    yield* emitTokenBytes(part);
                  } else if (part.kind === "number") {
                    const font = yield* selectedFont(st.fontOverride ? [st.fontOverride] : activeFonts, st.fontName);
                    const vertical = !!font?.verticalMetrics;
                    const shiftUser = -part.value * st.fontSize / 1000 * (vertical ? 1 : st.horizScale / 100);
                    tm = multiplyMatrices([1, 0, 0, 1, vertical ? 0 : shiftUser, vertical ? shiftUser : 0], tm);
                  }
                  item = items.next();
                }
                break;
              }
            }
          }
          if (node.end !== false && hasTextClip) {
            if (pendingStoredTextClip) {
              const path = yield {kind:"path-finish",writer:pendingStoredTextClip};
              if (!path || !("kind" in path) || path.kind !== "stored-path") throw new TypeError("Expected stored text clip");
              yield* appendClip(st, {segments:[],storedSegments:path,fillRule:"nonzero"});
            } else yield* appendClip(st, pendingTextClip);
            pendingTextClip = [];
            pendingStoredTextClip = undefined;
            hasTextClip = false;
          }
          activeTm = tm;
          activeTlm = tlm;
          break;
        }
      }
    }
    } catch (error) { failed = true; throw error; }
    finally {
      while (storedGraphics ? storedGraphics.length : graphics.length) { const parent=yield* popGroup(graphics, storedGraphics); if(parent)restoreGroup(parent); }
      if (!exhausted) closeEvaluationIterators([iterator], failed);
    }
  };

  yield* walkNodes(undefined);
}

/** Synchronous input driver for the same resumable evaluator. */
export function* evaluateContentStreamSteps(params: PdfContentEvaluationOptions): Generator<PdfEvaluationOperation, void, void> {
  const input = params.nodes[Symbol.iterator]();
  const work = evaluateContentSteps(params);
  const fontCaches = new WeakMap<PdfCosDict, Map<string, ResolvedPageFont | undefined>>();
  const defaultFonts = new Map<string, ResolvedPageFont | undefined>();
  const nestedInputs = new Map<PdfEvaluationContentSource, Iterator<PdfContentEvent>>();
  let failed = false, exhausted = false;
  try {
    let step = work.next();
    while (!step.done) {
      if (step.value.kind === "node") {
        const source = step.value.source;
        let cursor = source ? nestedInputs.get(source) : input;
        if (!cursor) {
          if (!params.cosDoc || !source) throw new PdfError("E_CAPABILITY", "Nested PDF content requires a source driver");
          cursor = parseContentEvents(params.cosDoc.decodeStream(source.stream));
          nestedInputs.set(source, cursor);
        }
        const next = cursor.next();
        if (next.done) {
          if (source) nestedInputs.delete(source);
          else exhausted = true;
        }
        step = work.next(next.done ? undefined : next.value);
      } else if ((step.value.kind === "dictionary-value" || step.value.kind === "dash-array" || step.value.kind === "array-reference" || step.value.kind === "array-item" || step.value.kind === "string-bytes" || step.value.kind === "font-width" || step.value.kind === "font-unicode" || step.value.kind === "cmap-lookup" || step.value.kind === "cmap-character" || step.value.kind === "truetype-number" || step.value.kind === "truetype-path" || step.value.kind === "cid-gid" || step.value.kind === "frame-push" || step.value.kind === "frame-pop" || step.value.kind === "capture-append" || step.value.kind === "transform-path" || step.value.kind === "append-clip" || step.value.kind === "path-append" || step.value.kind === "path-finish")) {
        throw new PdfError("E_CAPABILITY", "Stored PDF paths require an asynchronous source driver");
      } else if (step.value.kind === "shading") {
        if (!params.cosDoc) throw new PdfError("E_CAPABILITY", "PDF shading requires a source driver");
        const request = step.value;
        step = work.next({ kind: "shading", image: renderShadingDictToImage(params.cosDoc, request.dict, request.matrix, request.bounds,
          request.alpha, request.name, request.clipRect, request.stream, request.blendMode, params.onShadingAllocation) });
      } else if (step.value.kind === "color") {
        step = work.next({ kind: "color", value: runColorProgram(params.cosDoc, convertContentColorSteps(Boolean(params.cosDoc), undefined, step.value.name, step.value.components, step.value.resources)) });
      } else if (step.value.kind === "inline-image") {
        if (!(step.value.data instanceof Uint8Array)) throw new PdfError("E_CAPABILITY", "Retained inline images require an asynchronous source driver");
        step = work.next({ kind: "decoded-image", image: decodeInlineImageNodeToRgba(params.cosDoc, step.value.dict, step.value.data, step.value.resources, step.value.fillColor) });
      } else if (step.value.kind === "transfer-functions") {
        step = work.next({ kind: "transfer-functions", value: runColorProgram(params.cosDoc, evaluateTransferMapsSteps(step.value.functions)) });
      } else if (step.value.kind === "mask-parameters") {
        if (!params.cosDoc) throw new PdfError("E_CAPABILITY", "PDF soft-mask parameters require a source driver");
        step = work.next({ kind: "mask-parameters", value: runColorProgram(params.cosDoc, resolveMaskParameterSteps(step.value.mask, step.value.form, step.value.resources)) });
      } else if (step.value.kind === "image") {
        if (!params.cosDoc) throw new PdfError("E_CAPABILITY", "PDF image decoding requires a source driver");
        step = work.next({ kind: "decoded-image", image: decodeXObjectImageToRgba(params.cosDoc, step.value.stream, step.value.resources, step.value.fillColor) });
      } else if (step.value.kind === "close-content") {
        const cursor = nestedInputs.get(step.value.source);
        nestedInputs.delete(step.value.source);
        cursor?.return?.();
        step = work.next();
      } else if (step.value.kind === "resolve" || step.value.kind === "catalog") {
        step = work.next({ kind: "resolved", node: params.cosDoc?.resolve(step.value.kind === "catalog" ? params.cosDoc.rootRef : step.value.node) });
      } else if (step.value.kind === "font") {
        const { resources, name } = step.value;
        let cache = resources ? fontCaches.get(resources) : defaultFonts;
        if (!cache) { cache = new Map(); fontCaches.set(resources!, cache); }
        if (!cache.has(name)) cache.set(name, resolvePageFonts(params.cosDoc, resources, name).get(name));
        step = work.next(cache.get(name));
      } else {
        yield step.value;
        step = work.next();
      }
    }
  } catch (error) { failed = true; throw error; }
  finally { closeEvaluationIterators([work, ...nestedInputs.values(), exhausted ? undefined : input], failed); }
}

export function evaluateContentStreamToDisplayList(params: PdfContentEvaluationOptions): PdfDisplayList {
  const glyphs: PdfPlacedGlyph[] = [];
  const paths: PdfEvaluatedPath[] = [];
  const images: PdfEvaluatedImage[] = [];
  const operations: PdfPaintOperation[] = [];
  for (const { operation, captured, insideSoftMask } of evaluateContentStreamSteps(params)) {
    if (!captured) operations.push(operation);
    if (insideSoftMask) continue;
    switch (operation.kind) {
      case "path": paths.push(operation.value); break;
      case "image": images.push(operation.value); break;
      case "glyph": glyphs.push(operation.value); break;
    }
  }
  return {
    pageIndex: params.pageIndex,
    width: params.width,
    height: params.height,
    ...(params.origin ? { origin: params.origin } : {}),
    rotation: params.rotation ?? 0,
    glyphs,
    paths,
    images,
    operations,
    annotations: params.annotations ? [...params.annotations] : [],
  };
}

export function extractPageAnnotations(cosDoc: ParsedCosDocument, pageDict: PdfCosDict): PdfLinkAnnotation[] {
  function pageNumber(reference: import("../ast.js").PdfCosRef): number | undefined {
    const visited = new Set<number>();
    const frames: PdfAnnotationFrame[] = [];
    const work = annotationPageNumberSteps(cosDoc.rootRef, reference);
    let step = work.next();
    while (!step.done) {
      const request = step.value;
      if (request.kind === "resolve") step = work.next(cosDoc.resolve(request.node));
      else if (request.kind === "push-traversal-frame") { frames.push(request.frame); step = work.next(); }
      else if (request.kind === "pop-traversal-frame") step = work.next(frames.pop());
      else if (request.kind === "visit-page") {
        const number = request.reference.objectNumber, added = !visited.has(number);
        visited.add(number); step = work.next(added);
      } else throw new TypeError("Unexpected annotation page lookup request");
    }
    return step.value;
  }
  function namedDestination(node: PdfCosNode | undefined, name: string): PdfCosNode | undefined {
    const identities = new Map<PdfCosNode | string, number>(), active = new Set<number>(), frames: PdfAnnotationFrame[] = [];
    const work = annotationNameDestinationSteps(node,name); let step = work.next();
    while (!step.done) {
      const request = step.value;
      if (request.kind === "resolve") step = work.next(cosDoc.resolve(request.node));
      else if (request.kind === "push-traversal-frame") { frames.push(request.frame); step = work.next(); }
      else if (request.kind === "pop-traversal-frame") step = work.next(frames.pop());
      else if (request.kind === "enter-name-node") {
        const node = request.node, key = node.kind === "ref" ? `${node.objectNumber}:${node.generationNumber}` : node;
        let id = identities.get(key); if(id === undefined) {id = identities.size; identities.set(key,id);}
        if(active.has(id)) step = work.next(); else {active.add(id); step = work.next(id);}
      } else if (request.kind === "leave-name-node") { active.delete(request.identity); step = work.next(); }
      else throw new TypeError("Unexpected annotation name lookup request");
    }
    return step.value;
  }
  const output: PdfLinkAnnotation[] = [];
  const work = extractPageAnnotationSteps(pageDict, cosDoc.rootRef);
  let step = work.next();
  while (!step.done) {
    const request = step.value;
    if (request.kind === "annotation") { output.push(request.annotation); step = work.next(); }
    else if (request.kind === "resolve") step = work.next(cosDoc.resolve(request.node));
    else if (request.kind === "page-number") step = work.next(pageNumber(request.reference));
    else if (request.kind === "named-destination") step = work.next(namedDestination(request.node, request.name));
    else throw new TypeError("Unexpected annotation request");
  }
  return output;
}
