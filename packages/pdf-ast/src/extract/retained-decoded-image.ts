import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { readStoredItems } from "../content/stored-record.js";
import { readPdfDictionaryValue } from "../content/stored-dictionary.js";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import { cosDict, dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { decodePdfStreamChunks, pdfImageCodec } from "../cos/filter-stream.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import type { PdfRetainedReader } from "../retained-reader.js";
import { PdfFileSource } from "../source.js";
import type { ResolvedColorSpace } from "./images.js";
import { openRetainedImageColor } from "./retained-color.js";
import type { PdfRetainedImage } from "./retained-images.js";
import { PdfRetainedJpeg } from "./retained-jpeg.js";
import { readJpegHeader } from "./jpeg-header.js";
import { readStreamedJpegHeader } from "./streamed-jpeg-header.js";
import { readJpxHeader } from "./jpx-header.js";
import { PdfRetainedJpx } from "./retained-jpx.js";
import { PdfRetainedJbig2 } from "./retained-jbig2.js";
import { applyRetainedImageMask } from "./retained-mask.js";
import { ReplayedSamples } from "./replayed-samples.js";
import { decodeRetainedSampleRows } from "./retained-samples.js";

type Input = Pick<PdfRetainedImage, "dict" | "resources" | "contents"> & Partial<Pick<PdfRetainedImage, "inline">>;
export interface PdfRetainedImageDecodeOptions {
  readonly colorProfiles?: import("../content/icc-color.js").PdfColorProfiles | undefined;
  /** Avoid retaining external Flate/direct JPEG bytes for metadata; pixels and native exports reopen the source. */
  readonly metadataOnly?: boolean;
  /** Read JPX headers now and decode pixels only if rows are requested (without masks). */
  readonly deferJpxPixels?: boolean;
  /** Extract stencil bits as black/white pixels without applying /Decode. */
  readonly stencilAsBitmap?: boolean;
  /** Extract CMYK ink rows without RGB conversion or alpha masks. */
  readonly preserveCmyk?: boolean;
  readonly applyMasks?: boolean;
  readonly applySoftMask?: boolean;
  readonly maxWorkingBytes?: number;
  /** Compose decoder and color allocations with a containing resource owner. */
  readonly onAllocation?: (bytes: number) => void;
  readonly maxStagingBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxDepth?: number;
  readonly chunkBytes?: number;
  readonly signal?: AbortSignal;
  readonly fillColor?: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number } | undefined;
}
function maximum(value: number | undefined, name: string) {
  if (value === undefined || value === Infinity) return Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid ${name}`);
  return value;
}
interface Budget { working: number; staged: number }
/** One owned image: admitted metadata and caller-backed sample/mask storage.
 * JPEG coefficients without masks wait for rows after bounded header validation.
 * JBIG2 without masks retains encoded image/globals until rows request decoding.
 * External Flate samples without masks can wait for rows unless a finite staging
 * limit requires eager validation. Consume rows once and close; no whole RGBA
 * plane is collected. */
export class PdfRetainedDecodedImage {
  private iterator: AsyncGenerator<Uint8Array, void, void> | undefined;
  private released: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private constructor(readonly width: number, readonly height: number, readonly bitsPerComponent: number,
    readonly color: ResolvedColorSpace, readonly encoding: "image" | "jpeg" | "jpx" | "jbig2" | "ccitt",
    private readonly produce: () => AsyncGenerator<Uint8Array, void, void>, private readonly dispose: () => Promise<void>,
    private readonly nativeSource: Pick<PdfFileSource, "size" | "stream"> | undefined, private readonly globalsSource: PdfFileSource | undefined,
    /** Final rows have at most two RGBA colors, including opacity. */
    readonly bilevel = false) {}
  get nativeByteLength(): number | undefined { return this.nativeSource?.size; }
  get globalsByteLength(): number | undefined { return this.globalsSource?.size; }
  /** Read before rows finish or close releases this owner's staging. */
  async *nativeContents(kind: "image" | "globals" = "image"): AsyncGenerator<Uint8Array, void, void> {
    if (this.released) throw new PdfError("E_CAPABILITY", "Retained image is closed");
    const source = kind === "globals" ? this.globalsSource : this.nativeSource;
    if (!source) throw new PdfError("E_CAPABILITY", "Retained image has no native payload");
    yield* source.stream();
  }
  static async open(document: PdfRetainedReader, image: Input, storage: PdfIndexStorage, options: PdfRetainedImageDecodeOptions = {}): Promise<PdfRetainedDecodedImage> {
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const owner = await this.decode(document, image, storage, { ...options, signal }, { working: 0, staged: 0 }, 0);
    owner.controller = controller; return owner;
  }
  private static async decode(document: PdfRetainedReader, image: Input, storage: PdfIndexStorage, options: PdfRetainedImageDecodeOptions,
    budget: Budget, depth: number): Promise<PdfRetainedDecodedImage> {
    const workingLimit = maximum(options.maxWorkingBytes, "maxWorkingBytes"), stagingLimit = maximum(options.maxStagingBytes, "maxStagingBytes"), outputLimit = maximum(options.maxOutputBytes, "maxOutputBytes");
    const maxDepth = options.maxDepth ?? document.depthLimit, chunkBytes = options.chunkBytes ?? 4096;
    const stageCacheBytes = storage.memoryBudget ? 0 : defaultStorageCacheBytes;
    if ((maxDepth !== Infinity && (!Number.isSafeInteger(maxDepth) || maxDepth < 0)) || !Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) throw new RangeError("Invalid image decoder limits");
    if (depth > maxDepth) throw new PdfError("E_LIMIT", "PDF image mask depth limit exceeded");
    const { signal } = options; signal?.throwIfAborted(); const sources = new Set<PdfFileSource>(); let owned = 0;
    let colorStaged=0,codecStaged=0;
    let codecBacking:PagedStorage|undefined;
    let replayed: ReplayedSamples | undefined;
    let colorOwner:Awaited<ReturnType<typeof openRetainedImageColor>>|undefined;
    let codec: PdfRetainedJpeg | PdfRetainedJpx | PdfRetainedJbig2 | undefined;
    function charge(bytes: number) {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > workingLimit - budget.working) throw new PdfError("E_LIMIT", "PDF image working byte limit exceeded");
      options.onAllocation?.(bytes);
      budget.working += bytes; owned += bytes;
    }
    async function release(source: PdfFileSource) {
      if (!sources.delete(source)) return;
      budget.staged -= source.size; budget.working -= stageCacheBytes + chunkBytes * 3; owned -= stageCacheBytes + chunkBytes * 3; await source.close();
    }
    async function cleanup() {
      codec?.close(); codec = undefined; const results = await Promise.allSettled([...sources].map(release).concat(replayed ? [replayed.close()] : [],colorOwner?[colorOwner.close()]:[],codecBacking?[codecBacking.close()]:[])); colorOwner=undefined;codecBacking=undefined;budget.staged-=codecStaged;codecStaged=0; budget.staged-=colorStaged; colorStaged=0; budget.working -= owned; owned = 0;
      for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
    }
    async function stage(input: AsyncIterable<Uint8Array>) {
      charge(stageCacheBytes); charge(chunkBytes * 3); let written = 0;
      async function* admitted() { for await (const bytes of input) { if (bytes.length > stagingLimit - budget.staged) throw new PdfError("E_LIMIT", "PDF image staging byte limit exceeded"); budget.staged += bytes.length; written += bytes.length; yield bytes; } }
      try {
        const source = await PdfFileSource.fromStream(storage.fs, storage.directory, admitted(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), chunkBytes, maxInputBytes: stagingLimit, ...(signal ? { signal } : {}) }); sources.add(source); return source;
      } catch (error) { budget.staged -= written; budget.working -= stageCacheBytes + chunkBytes * 3; owned -= stageCacheBytes + chunkBytes * 3; throw error; }
    }
    const valueStorage = image.dict.storedEntries?.storage;
    const backedValues = valueStorage ? {
      dictionaryStorage:valueStorage, arrayStorage:valueStorage, stringStorage:valueStorage, containerStorage:valueStorage,
      deferDictionaryValues:true, deferArrayValues:true, storeRootArray:true,
    } : undefined;
    async function resolve(node: PdfCosNode | undefined, preserveBacking = false) {
      signal?.throwIfAborted();
      return (await document.lookup(node, preserveBacking ? backedValues : undefined, undefined, preserveBacking))?.value;
    }
    async function prefix(node: PdfCosNode | undefined, count: number): Promise<PdfCosNode[] | undefined> {
      const value = await resolve(node, true);
      if (value?.kind !== "array") return undefined;
      if (!value.storedItems) return value.items.slice(0, count);
      const result: PdfCosNode[] = [];
      for await (const item of readStoredItems<PdfCosNode>(value.storedItems, signal)) {
        result.push(item);
        if (result.length === count) break;
      }
      return result;
    }
    async function number(node: PdfCosNode | undefined, fallback: number) { const value = await resolve(node); return value?.kind === "number" ? value.value : fallback; }
    async function pairs(dict: PdfCosDict) {
      const node = (await readPdfDictionaryValue(dict, "Decode", signal)) ?? (await readPdfDictionaryValue(dict, "D", signal));
      if (node === undefined) return undefined;
      const value = await resolve(node);
      if (value?.kind === "null") return undefined;
      if (value?.kind !== "array" || value.items.length < 2 || value.items.length % 2 !== 0) throw new PdfError("E_PARSE", "Invalid image Decode");
      charge(value.items.length * 16); const result: [number, number][] = [];
      for (let i = 0; i + 1 < value.items.length; i += 2) {
        const low = await resolve(value.items[i]), high = await resolve(value.items[i + 1]);
        if (low?.kind !== "number" || high?.kind !== "number" || !Number.isFinite(low.value) || !Number.isFinite(high.value)) throw new PdfError("E_PARSE", "Invalid image Decode");
        result.push([low.value, high.value]);
      }
      return result;
    }
    try {
      const dict = image.dict; let width = Math.max(1, Math.round(await number((await readPdfDictionaryValue(dict, "Width", signal)) ?? (await readPdfDictionaryValue(dict, "W", signal)), 1)));
      let height = Math.max(1, Math.round(await number((await readPdfDictionaryValue(dict, "Height", signal)) ?? (await readPdfDictionaryValue(dict, "H", signal)), 1)));
      function admitOutput() { if (!Number.isSafeInteger(width * height) || width * height > Math.floor(outputLimit / 4)) throw new PdfError("E_LIMIT", "PDF image output byte limit exceeded"); }
      admitOutput();
      const maskNode = await resolve((await readPdfDictionaryValue(dict, "ImageMask", signal)) ?? (await readPdfDictionaryValue(dict, "IM", signal))); const stencil = maskNode?.kind === "boolean" && maskNode.value;
      let bitsPerComponent = await number((await readPdfDictionaryValue(dict, "BitsPerComponent", signal)) ?? (await readPdfDictionaryValue(dict, "BPC", signal)), stencil ? 1 : 8);
      const filterNode = await resolve((await readPdfDictionaryValue(dict, "Filter", signal)) ?? (await readPdfDictionaryValue(dict, "F", signal))); const filters: string[] = [];
      for (const node of filterNode?.kind === "array" ? filterNode.items : filterNode ? [filterNode] : []) { const value = await resolve(node); if (value?.kind === "name") { charge(value.decoded.length * 2 + 32); filters.push(value.decoded); } }
      const index = filters.findIndex(filter => pdfImageCodec(filter)); const encoding = index < 0 ? "image" : pdfImageCodec(filters[index]!)!;
      const native = encoding !== "image" && encoding !== "ccitt";
      const smaskInData = encoding === "jpx" ? await number(await readPdfDictionaryValue(dict, "SMaskInData", signal), 0) : 0;
      if (smaskInData !== 0 && smaskInData !== 1)
        throw new PdfError("E_CAPABILITY", `Unsupported JPEG 2000 SMaskInData ${smaskInData}`);
      const alpha = smaskInData === 1;
      const parameters = await resolve((await readPdfDictionaryValue(dict, "DecodeParms", signal)) ?? (await readPdfDictionaryValue(dict, "DP", signal)));
      const parameter = parameters?.kind === "array" ? await resolve(parameters.items[index]) : parameters;
      const masks: { source: PdfFileSource; width: number; height: number; mode: "soft" | "explicit"; matte?: [number, number, number] }[] = [];
      for (const key of ["SMask", "Mask"] as const) {
        if (options.applyMasks === false || (key === "SMask" && options.applySoftMask === false)) continue;
        if (key === "Mask" && !native && stencil && options.fillColor) continue;
        const value = await document.lookup(await readPdfDictionaryValue(dict, key, signal, {preserveDeferred:true}), backedValues, undefined, true); if (!value?.stream || value.value.kind !== "dict" || !value.reference) continue;
        const ref = value.reference;
        const child = await this.decode(document, { dict: value.value, resources: image.resources, contents: selected => document.objects.decodeStream(ref.objectNumber, ref.generationNumber, { raw: selected?.raw ?? false, stopBeforeImageCodec: selected?.native ?? false }) }, storage,
          { ...options, fillColor: undefined }, budget, depth + 1);
        let source: PdfFileSource;
        try { source = await stage(child.rows()); } catch (error) { try { await child.close(); } catch { /* Preserve staging failure. */ } throw error; }
        await child.close();
        let matte: [number, number, number] | undefined;
        const matteValues = key === "SMask" ? await prefix(await readPdfDictionaryValue(value.value, "Matte", signal, {preserveDeferred:true}), 4) : undefined;
        if (matteValues?.length) {
          const nums: number[] = []; for (const item of matteValues) nums.push(await number(item, 0));
          matte = nums.length >= 4 ? [Math.round((1 - nums[0]!) * (1 - nums[3]!) * 255), Math.round((1 - nums[1]!) * (1 - nums[3]!) * 255), Math.round((1 - nums[2]!) * (1 - nums[3]!) * 255)]
            : nums.length >= 3 ? [Math.round(nums[0]! * 255), Math.round(nums[1]! * 255), Math.round(nums[2]! * 255)] : [Math.round(nums[0]! * 255), Math.round(nums[0]! * 255), Math.round(nums[0]! * 255)];
        }
        masks.push({ source, width: child.width, height: child.height, mode: key === "SMask" ? "soft" : "explicit", ...(matte ? { matte } : {}) });
      }
      const colorNode = (await readPdfDictionaryValue(dict, "ColorSpace", signal)) ?? (await readPdfDictionaryValue(dict, "CS", signal));
      if(!stencil)colorOwner = await openRetainedImageColor(document, colorNode, image.resources, storage,
        { colorProfiles: options.colorProfiles, maxWorkingBytes: workingLimit - budget.working, maxStagingBytes: stagingLimit - budget.staged, chunkBytes, onAllocation: charge, onStaging(bytes){if(bytes>stagingLimit-budget.staged)throw new PdfError("E_LIMIT","PDF image staging byte limit exceeded");budget.staged+=bytes;colorStaged+=bytes;}, ...(signal ? { signal } : {}) });
      let color:ResolvedColorSpace=colorOwner?.color??{colorSpace:"gray",components:1};
      let nativeSource: PdfFileSource | undefined, globals: PdfFileSource | undefined;
      let first = 0; if (document.encryption) for (let i = 0; i < filters.length; i++) if (filters[i] === "Crypt") first = i + 1;
      const decode = stencil && options.stencilAsBitmap ? [[1, 0] as const] : await pairs(dict);
      const deferredFlate = image.inline === false && options.applyMasks === false
        && (options.maxStagingBytes === undefined || options.maxStagingBytes === Infinity)
        && filters.length === first + 1 && ["FlateDecode", "Fl"].includes(filters[first]!);
      let retainedRaw: PdfFileSource | undefined;
      if (options.metadataOnly && image.inline === false && options.applyMasks === false
          && encoding === "jpeg" && filters.length === first + 1) {
        // Inspect the complete admitted/decrypted stream with fixed header state.
        // Transport wrappers retain their existing staging/recovery path below.
        charge(256);
        const releaseHeader = storage.memoryBudget?.reserve(256);
        let inspected: Awaited<ReturnType<typeof readStreamedJpegHeader>>;
        try {
          inspected = await readStreamedJpegHeader(image.contents({ raw: true }), stagingLimit - budget.staged, outputLimit, signal);
        } finally { releaseHeader?.(); }
        if (inspected.header) {
          if ((color.isSeparation || color.isDeviceN) && color.components !== inspected.header.components)
            throw new PdfError("E_PARSE", "JPEG color component mismatch");
          // The occurrence remains alive until its caller advances the iterator.
          // Materialize once only if native bytes or pixels are actually requested.
          let decoded: Promise<PdfRetainedDecodedImage> | undefined;
          async function* rows(): AsyncGenerator<Uint8Array> {
            yield* (await (decoded ??= decodeSamples())).produce();
          }
          const source = { size: inspected.size, async *stream() {
            yield* (await (decoded ??= decodeSamples())).nativeContents();
          } };
          return new PdfRetainedDecodedImage(width, height, 8, color, encoding, rows, cleanup, source, undefined);
        }
        // Unusual/malformed headers still use the pixel decoder's recovery.
      }
      if (deferredFlate && options.metadataOnly) {
        // Consume the original bounded/decrypted source so I/O failures and
        // cancellation still reach metadata callers, without an unused copy.
        let size = 0;
        for await (const bytes of image.contents({ raw: true })) {
          signal?.throwIfAborted();
          if (bytes.length > stagingLimit - budget.staged - size) throw new PdfError("E_LIMIT", "PDF image staging byte limit exceeded");
          size += bytes.length;
        }
        signal?.throwIfAborted();
      } else retainedRaw = await stage(image.contents({ raw: true }));
      if (deferredFlate) {
        // External Flate dimensions and color come from the admitted dictionary.
        // Validate samples only when pixels are consumed. A finite
        // staging limit still requires eager counting of the actual decoded size.
        async function* rows(): AsyncGenerator<Uint8Array> {
          const decoded = await decodeSamples();
          yield* decoded.produce();
        }
        return new PdfRetainedDecodedImage(width, height, bitsPerComponent, color, encoding, rows, cleanup, undefined, undefined, bitsPerComponent === 1 && color.components === 1);
      }
      async function decodeSamples(): Promise<PdfRetainedDecodedImage> {
        const raw = retainedRaw ?? await stage(image.contents({ raw: true }));
        let samples = raw;
        for (let i = first; i < filters.length && !(native && pdfImageCodec(filters[i]!)); i++) {
          let decodeError: unknown, readError: unknown; const previous = samples;
          if (i === index) nativeSource = samples;
          async function* input() { try { yield* previous.stream(0, previous.size, signal); } catch (error) { readError = error; throw error; } }
          const parms = parameters?.kind === "array" ? await resolve(parameters.items[i]) : parameters;
          const filter = filters[i]!;
          const flate = filter === "FlateDecode" || filter === "Fl";
          const lzw = filter === "LZWDecode" || filter === "LZW";
          const ccitt = pdfImageCodec(filter) === "ccitt";
          const parameterNumber = (key: string, fallback: number) => number(parms?.kind === "dict" ? dictGet(parms, key) : undefined, fallback);
          let rowBytes = 0;
          if (ccitt) rowBytes = Math.ceil(Math.max(1, await parameterNumber("Columns", 1728)) / 8);
          else if ((flate || lzw) && await parameterNumber("Predictor", 1) > 1) rowBytes = Math.ceil(await parameterNumber("Colors", 1) * await parameterNumber("Columns", 1) * await parameterNumber("BitsPerComponent", 8) / 8);
          // Conservative Flate history/Huffman/codec allowance; LZW has a fixed
          // 4096-entry prefix, suffix and expansion stack. Predictors own two rows.
          const filterWorking = (flate ? 512 * 1024 : lzw ? 16384 : 0) + Math.max(0, rowBytes) * 2 + chunkBytes * 8;
          charge(filterWorking);
          async function* decode() {
            try {
              yield* decodePdfStreamChunks(cosDict({ Filter: { kind: "name", decoded: filters[i]!, rawBytes: new TextEncoder().encode(filters[i]!) }, ...(parms ? { DecodeParms: parms } : {}) }), input,
                { chunkBytes, maxRowBytes: Math.max(0, rowBytes), maxDecodedBytes: stagingLimit, ...(signal ? { signal } : {}) });
            } catch (error) { decodeError = error; throw error; }
          }
          try {
            if (!native && i === filters.length - 1 && color.colorSpace !== "index") {
              // Validate once without retaining output, then replay rows. Counting
              // first keeps truncation, quotas and filter recovery exact, including
              // CCITT native exports that never request the decoded samples.
              let size = 0;
              for await (const bytes of decode()) {
                if (bytes.length > stagingLimit - budget.staged - size) throw new PdfError("E_LIMIT", "PDF image staging byte limit exceeded");
                size += bytes.length;
              }
              replayed = new ReplayedSamples(size, chunkBytes, decode);
              charge(chunkBytes);
            } else {
              samples = await stage(decode());
              if (previous !== raw && previous !== nativeSource) await release(previous);
            }
          }
          catch (error) {
            signal?.throwIfAborted();
            if (readError !== undefined) throw readError;
            if (error !== decodeError || !(error instanceof PdfError) || !["E_CAPABILITY", "E_PARSE"].includes(error.code)) throw error;
            if (encoding !== "image") nativeSource ??= samples;
            if (!native) { if (samples !== raw && samples !== nativeSource) await release(samples); samples = raw; }
            break;
          } finally { if (!replayed) { budget.working -= filterWorking; owned -= filterWorking; } }
        }
        if (native) nativeSource = samples;
        if (samples !== raw && raw !== nativeSource) await release(raw);
        const colorTransform = parameter?.kind === "dict" ? await resolve(dictGet(parameter, "ColorTransform")) : undefined;
        const codecOptions = { preserveCmyk: options.preserveCmyk ?? false, onDecoderAllocation: charge, maxWorkingBytes: workingLimit - budget.working, maxOutputBytes: outputLimit, ...(signal ? { signal } : {}) };
        if (encoding === "jpx" && options.deferJpxPixels && options.applyMasks === false) {
          if (index !== filters.length - 1) throw new PdfError("E_CAPABILITY", "Filters after JPEG 2000 are unsupported");
          charge(84);
          const header = readJpxHeader(samples.size, outputLimit);
          let step = header.next(), requests = 0;
          while (!step.done) {
            if (++requests % 4096 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
            const { offset, length } = step.value;
            step = header.next(await samples.read(offset, length, signal));
          }
          const metadata = step.value;
          const components = metadata.components - (alpha ? 1 : 0);
          if (!colorNode) {
            if (![1, 3, 4].includes(components)) throw new PdfError("E_CAPABILITY", "Unsupported JPEG 2000 component count");
            color = { colorSpace: components === 1 ? "gray" : components === 4 ? "cmyk" : "rgb", components };
          }
          if (color.components !== components) throw new PdfError("E_PARSE", "JPEG 2000 color component mismatch");
          async function* rows(): AsyncGenerator<Uint8Array> {
            const decoded = await PdfRetainedDecodedImage.decode(document, image, storage, { ...options, deferJpxPixels: false }, budget, depth);
            try { yield* decoded.rows(); } finally { await decoded.close(); }
          }
          return new PdfRetainedDecodedImage(metadata.width, metadata.height, metadata.bitsPerComponent, color, encoding, rows, cleanup, nativeSource, globals);
        }
        if (encoding === "jpeg" && options.applyMasks === false) {
          // Metadata/native export owns only the encoded source. Keep the same
          // staged source and color owner when rows later request full decoding.
          charge(256);
          const header = readJpegHeader(samples.size, outputLimit);
          let step = header.next(), requests = 0;
          while (!step.done) {
            if (++requests % 4096 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
            step = header.next(await samples.read(step.value.offset, step.value.length, signal));
          }
          if (step.value) {
            if ((color.isSeparation || color.isDeviceN) && color.components !== step.value.components)
              throw new PdfError("E_PARSE", "JPEG color component mismatch");
            async function* rows(): AsyncGenerator<Uint8Array> {
              const decoded = await decodePixels();
              yield* decoded.produce();
            }
            return new PdfRetainedDecodedImage(width, height, 8, color, encoding, rows, cleanup, nativeSource, globals);
          }
        }
        if (encoding === "jbig2") {
          const globalsValue = parameter?.kind === "dict" ? await document.lookup(dictGet(parameter, "JBIG2Globals"), undefined, undefined, true) : undefined;
          if (globalsValue?.stream && globalsValue.reference) globals = await stage(document.objects.decodeStream(globalsValue.reference.objectNumber, globalsValue.reference.generationNumber));
          if (options.applyMasks === false) {
            // PDF dimensions describe listing/native export. Unsupported pixel
            // features must not prevent copying the encoded image and globals.
            async function* rows(): AsyncGenerator<Uint8Array> {
              const decoded = await decodePixels();
              yield* decoded.produce();
            }
            return new PdfRetainedDecodedImage(width, height, bitsPerComponent, color, encoding, rows, cleanup, nativeSource, globals, bitsPerComponent === 1 && color.components === 1);
          }
        }
        return decodePixels();
        async function decodePixels(): Promise<PdfRetainedDecodedImage> {
          if (encoding === "jpeg" || encoding === "jpx" || encoding === "jbig2") {
            charge(defaultStorageCacheBytes); charge(32768);
            codecBacking=new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}),fs:storage.fs,cwd:storage.directory,env:{},signal:signal??new AbortController().signal});
            const backing=codecBacking;
            const storedOptions={...codecOptions,maxWorkingBytes:workingLimit-budget.working,
              coefficientStorage:{allocate(length:number){if(length>stagingLimit-budget.staged)throw new PdfError("E_LIMIT","PDF image staging byte limit exceeded");const position=backing.allocate(length);budget.staged+=length;codecStaged+=length;return position;},read:backing.read.bind(backing),write:backing.write.bind(backing)}};
            if (encoding === "jbig2") {
              codec = await PdfRetainedJbig2.open(samples, width, height, { ...codecOptions, bitmapStorage: storedOptions.coefficientStorage, maxWorkingBytes: workingLimit - budget.working, ...(globals ? { globals } : {}) });
            } else codec=encoding==="jpeg"
              ?await PdfRetainedJpeg.open(samples,{...storedOptions,...(color.isSeparation||color.isDeviceN?{color}:{}),isSourcePdf:true,decode,colorTransform:colorTransform?.kind==="number"?colorTransform.value:undefined})
              :await PdfRetainedJpx.open(samples,{...storedOptions,alpha,...(colorNode?{color}:{})});
          }
          if (codec) { if (encoding !== "jpeg") { width = codec.width; height = codec.height; } bitsPerComponent = encoding === "jbig2" ? bitsPerComponent : 8;
            if (codec instanceof PdfRetainedJpx) color = codec.color; }
          admitOutput();
          // Compose at the largest resolution on each axis; shrinking the mask first
          // can erase an entire text-shaped mask over a constant-color image.
          const outputWidth = options.preserveCmyk && color.colorSpace === "cmyk" ? width : masks.reduce((size, mask) => Math.max(size, mask.width), width);
          const outputHeight = options.preserveCmyk && color.colorSpace === "cmyk" ? height : masks.reduce((size, mask) => Math.max(size, mask.height), height);
          if (!Number.isSafeInteger(outputWidth * outputHeight) || outputWidth * outputHeight > Math.floor(outputLimit / 4)) throw new PdfError("E_LIMIT", "PDF image output byte limit exceeded");
          if (outputWidth !== width || outputHeight !== height) charge(outputWidth * 4 + width * 4);
          const maskScratch = masks.reduce((sum, mask) => sum + outputWidth * 8 + mask.width * 4 + Math.min(chunkBytes, mask.width * 4), 0);
          const pixelScratch = codec ? width * 12 + 32 : width * (color.components * 2 + 4) + chunkBytes + color.components * 8;
          charge(maskScratch + pixelScratch);
          let bounds: number[] | undefined; const key = options.applyMasks === false ? undefined : await prefix(await readPdfDictionaryValue(dict, "Mask", signal, {preserveDeferred:true}), color.components * 2);
          if (!native && !(stencil && options.fillColor) && key && key.length >= color.components * 2) { bounds = []; charge(key.length * 8); for (const node of key) bounds.push(await number(node, 0)); }
          const currentCodec = codec;
          async function* jpegRows(): AsyncGenerator<Uint8Array> {
            const rows = currentCodec!.rows();
            let source: Uint8Array = new Uint8Array(0);
            let offset = 0, done = false;
            try {
              for (let y = 0; y < height; y++) {
                signal?.throwIfAborted();
                const row = new Uint8Array(width * 4).fill(255);
                let written = 0;
                while (written < row.length && !done) {
                  if (offset === source.length) {
                    const next = await rows.next();
                    if (next.done) { done = true; break; }
                    source = next.value; offset = 0;
                  }
                  const length = Math.min(row.length - written, source.length - offset);
                  row.set(source.subarray(offset, offset + length), written);
                  offset += length; written += length;
                }
                yield row;
              }
            } finally { await rows.return(); }
          }
          async function* jbig2Rows(): AsyncGenerator<Uint8Array> {
            const [low, high] = decode![0]!;
            for await (const row of currentCodec!.rows()) {
              signal?.throwIfAborted();
              for (let at = 0; at < row.length; at += 4) {
                if (at > 0 && at % 65536 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
                const gray = Math.round(255 * Math.max(0, Math.min(1, low + row[at]! / 255 * (high - low))));
                row[at] = row[at + 1] = row[at + 2] = gray;
              }
              yield row;
            }
          }
          async function* produce(): AsyncGenerator<Uint8Array> {
            const rows: AsyncIterable<Uint8Array> = currentCodec ? encoding === "jbig2" && decode ? jbig2Rows() : encoding === "jpeg" && (width !== currentCodec.width || height !== currentCodec.height) ? jpegRows() : currentCodec instanceof PdfRetainedJpx ? currentCodec.rows(options.preserveCmyk) : currentCodec.rows() : decodeRetainedSampleRows(replayed ?? samples, width, height, bitsPerComponent, color, { preserveCmyk: options.preserveCmyk ?? false, maxWorkingBytes: pixelScratch, maxOutputBytes: outputLimit, ...(decode ? { decode } : {}), ...(bounds ? { colorKeyMask: bounds } : {}), ...(signal ? { signal } : {}) });
            if (options.preserveCmyk && color.colorSpace === "cmyk") { yield* rows; return; }

            for await (const row of rows) {
              signal?.throwIfAborted();
              const fill = options.fillColor;
              if (stencil && fill) for (let x = 0; x < width; x++) {
                if (x > 0 && x % 16384 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
                const at = x * 4;
                // Preserve paint RGB under transparent coverage, including in
                // the packed palette consumed by Splash's independent filters.
                row[at + 3] = row[at] === 0 ? Math.max(0, Math.min(255, Math.round(fill.alpha * 255))) : 0;
                row[at] = Math.max(0, Math.min(255, Math.round(fill.r * 255)));
                row[at + 1] = Math.max(0, Math.min(255, Math.round(fill.g * 255)));
                row[at + 2] = Math.max(0, Math.min(255, Math.round(fill.b * 255)));
              }
              yield row;
            }
          }
          async function* expandedRows(): AsyncGenerator<Uint8Array> {
            let sourceY = 0, outputY = 0;
            for await (const row of produce()) {
              signal?.throwIfAborted();
              while (outputY < outputHeight && Math.floor(outputY * height / outputHeight) === sourceY) {
                const output = new Uint8Array(outputWidth * 4);
                for (let x = 0; x < outputWidth; x++) {
                  if (x > 0 && x % 16384 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
                  const at = Math.floor(x * width / outputWidth) * 4;
                  output.set(row.subarray(at, at + 4), x * 4);
                }
                outputY++; yield output;
              }
              sourceY++;
            }
          }
          async function* maskedRows(): AsyncGenerator<Uint8Array> {
            let rows: AsyncIterable<Uint8Array> = outputWidth === width && outputHeight === height ? produce() : expandedRows();
            if (!(options.preserveCmyk && color.colorSpace === "cmyk")) {
              for (const mask of masks) rows = applyRetainedImageMask(rows, outputWidth, outputHeight, mask, { mode: mask.mode, ...(mask.matte ? { matte: mask.matte } : {}), maxWorkingBytes: maskScratch, maxOutputBytes: outputLimit, ...(signal ? { signal } : {}) });
            }
            for await (const row of rows) {
              const fill = options.fillColor;
              if (!(options.preserveCmyk && color.colorSpace === "cmyk") && !stencil && fill && fill.alpha < 1) {
                for (let at = 3; at < row.length; at += 4) {
                  if (at > 3 && (at - 3) % 65536 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
                  row[at] = Math.round(row[at]! * fill.alpha);
                }
              }
              yield row;
            }
          }
          const bilevel = bitsPerComponent === 1 && color.components === 1 && masks.length === 0
            && (encoding === "image" || encoding === "ccitt" || encoding === "jbig2");
          return new PdfRetainedDecodedImage(outputWidth, outputHeight, bitsPerComponent, color, encoding, maskedRows, cleanup, nativeSource, globals, bilevel);
        }
      }
      return await decodeSamples();
    } catch (error) { try { await cleanup(); } catch { /* Preserve the primary failure. */ } throw error; }
  }
  rows(): AsyncGenerator<Uint8Array, void, void> {
    if (this.iterator || this.released) throw new PdfError("E_CAPABILITY", "Retained image rows are consumed or closed");
    this.iterator = this.consume();
    return this.iterator;
  }
  private async *consume(): AsyncGenerator<Uint8Array, void, void> {
    let failed = false;
    try { yield* this.produce(); } catch (error) { failed = true; throw error; }
    finally { try { await this.release(); } catch (error) { if (!failed) await Promise.reject(error); } }
  }
  private release(): Promise<void> { return this.released ??= this.dispose(); }
  async close(): Promise<void> { this.controller?.abort(); try { await this.iterator?.return(); } finally { await this.release(); } }
}
