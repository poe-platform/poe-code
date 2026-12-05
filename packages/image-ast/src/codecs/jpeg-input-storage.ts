import { jpegRowSampling, jpegUpsampleRow } from "./jpeg-upsampling.js";
import { jpegSourceHash } from "./jpeg-source.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { readJpegFrame } from "./jpeg-frame.js";
import { JpegTables } from "./jpeg-tables.js";
import { jpegCmyk, jpegColor, JpegColorEncoding } from "./jpeg-color.js";
import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";
import { isJpegBytes, idctScaledBlock } from "./jpeg.js";
import { applyJpegMetadata, type JpegMetadataState } from "./jpeg-metadata.js";
import { createJpegScan, type JpegComponentState } from "./jpeg-decode-kernel.js";

/** A block consumes at most 1986 wire bytes, including malformed spectral bands. */
class EntropyWindow {
  private pages = new Map<number, Uint8Array>();
  private work = 0;
  constructor(
    private readonly source: ImageByteSource,
    private readonly signal: AbortSignal
  ) {}
  async prepare(position: number) {
    this.signal.throwIfAborted();
    if (++this.work % 256 === 0) await defaultRuntime.yieldTurn(this.signal);
    const first = Math.floor(position / 4096);
    for (const key of this.pages.keys()) if (key < first || key > first + 1) this.pages.delete(key);
    for (let key = first; key <= first + 1 && key * 4096 < this.source.size; key++)
      if (!this.pages.has(key)) {
        const length = Math.min(4096, this.source.size - key * 4096),
          bytes = await this.source.read(key * 4096, length, { signal: this.signal });
        this.signal.throwIfAborted();
        if (!(bytes instanceof Uint8Array) || bytes.length !== length)
          throw new Error("Truncated JPEG source");
        this.pages.set(key, new Uint8Array(bytes));
      }
  }
  at(position: number): number | undefined {
    if (position >= this.source.size) return undefined;
    const page = this.pages.get(Math.floor(position / 4096));
    if (!page) throw new Error("JPEG block exceeded prepared source window");
    return page[position % 4096];
  }
}
interface CachedPage {
  position: number;
  bytes: Uint8Array;
  dirty: boolean;
}
/** One cache for every component and output plane, independent of image dimensions. */
class BackingCache {
  private pages = new Map<string, CachedPage>();
  private work = 0;
  constructor(
    private readonly storage: ImageByteStorage,
    private readonly signal: AbortSignal
  ) {}
  async checkpoint() {
    this.signal.throwIfAborted();
    if (++this.work % 16384 === 0) await defaultRuntime.yieldTurn(this.signal);
  }
  private async write(page: CachedPage) {
    if (page.dirty) {
      this.signal.throwIfAborted();
      await this.storage.write(page.position, page.bytes, { signal: this.signal });
      this.signal.throwIfAborted();
      page.dirty = false;
    }
  }
  async allocate(length: number): Promise<Region> {
    this.signal.throwIfAborted();
    if (!Number.isSafeInteger(length) || length < 0)
      throw new RangeError("Invalid JPEG backing length");
    const position = this.storage.allocate(length);
    if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(position + length))
      throw new RangeError("Invalid JPEG backing allocation");
    const zeros = new Uint8Array(Math.min(4096, length));
    for (let offset = 0; offset < length; offset += 4096) {
      this.signal.throwIfAborted();
      if (offset % 65536 === 0) await defaultRuntime.yieldTurn(this.signal);
      await this.storage.write(
        position + offset,
        zeros.subarray(0, Math.min(4096, length - offset)),
        { signal: this.signal }
      );
      this.signal.throwIfAborted();
    }
    return new Region(position, length, this);
  }
  async page(region: Region, offset: number): Promise<CachedPage> {
    await this.checkpoint();
    const index = Math.floor(offset / 4096),
      key = region.position + ":" + index;
    let page = this.pages.get(key);
    if (!page) {
      if (this.pages.size === 32) {
        const [oldKey, old] = this.pages.entries().next().value!;
        await this.write(old);
        this.pages.delete(oldKey);
      }
      const length = Math.min(4096, region.length - index * 4096),
        position = region.position + index * 4096;
      const bytes = await this.storage.read(position, length, { signal: this.signal });
      this.signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.length !== length)
        throw new Error("Truncated JPEG backing storage");
      page = { position, bytes: new Uint8Array(bytes), dirty: false };
      this.pages.set(key, page);
    }
    return page;
  }
  async flush() {
    for (const page of this.pages.values()) await this.write(page);
  }
}
class Region {
  constructor(
    readonly position: number,
    readonly length: number,
    private readonly cache: BackingCache
  ) {}
  async at(offset: number): Promise<number> {
    if (!Number.isInteger(offset) || offset < 0 || offset >= this.length) return NaN;
    return (await this.cache.page(this, offset)).bytes[offset % 4096]!;
  }
  async set(offset: number, value: number) {
    if (!Number.isInteger(offset) || offset < 0 || offset >= this.length) return;
    const page = await this.cache.page(this, offset);
    page.bytes[offset % 4096] = value;
    page.dirty = true;
  }
  /** Own bounded spans; never retain a borrowed backing page across cache I/O. */
  async read(offset: number, length: number): Promise<Uint8Array> {
    const bytes = new Uint8Array(Number.isInteger(offset) && offset >= 0
      ? Math.max(0, Math.min(length, this.length - offset)) : 0);
    for (let used = 0; used < bytes.length;) {
      const page = await this.cache.page(this, offset + used);
      const local = (offset + used) % 4096;
      const count = Math.min(bytes.length - used, page.bytes.length - local);
      bytes.set(page.bytes.subarray(local, local + count), used);
      used += count;
    }
    return bytes;
  }
  async write(offset: number, bytes: Uint8Array): Promise<void> {
    for (let used = 0; used < bytes.length;) {
      const page = await this.cache.page(this, offset + used);
      const local = (offset + used) % 4096;
      const count = Math.min(bytes.length - used, page.bytes.length - local);
      page.bytes.set(bytes.subarray(used, used + count), local);
      page.dirty = true;
      used += count;
    }
  }
  async coefficients(offset: number) {
    const block = new Int16Array(Math.max(0, Math.min(64, (this.length - offset) / 2)));
    for (let i = 0; i < block.length; i++)
      block[i] = (await this.at(offset + i * 2)) | ((await this.at(offset + i * 2 + 1)) << 8);
    return block;
  }
  async storeCoefficients(offset: number, block: Int16Array) {
    for (let i = 0; i < block.length; i++) {
      await this.set(offset + i * 2, block[i]! & 255);
      await this.set(offset + i * 2 + 1, block[i]! >>> 8);
    }
  }
}
interface StoredComponent extends JpegComponentState {
  id: number;
  step: number;
  h: number;
  v: number;
  qId: number;
  blocksX: number;
  blocksY: number;
  blocksFlat?: Region;
  pixels?: Region;
  stripPixels?: Region;
}
async function payloadBytes(reader: SourceBytes, start: number, length: number) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (await reader.at(start + i))!;
  return bytes;
}
export async function readJpegMetadataFromSource(source:ImageByteSource,signal:AbortSignal):Promise<ImageMetadata> {
  signal.throwIfAborted();
  const reader=new SourceBytes(source,signal,"JPEG");
  if (!isJpegBytes(await payloadBytes(reader, 0, Math.min(3, source.size))))
    throw new Error("Invalid JPEG signature");
  const state: JpegMetadataState = {
    width: 0,
    height: 0,
    channels: 3,
    isProgressive: false,
    density: 72,
    orientation: undefined
  };
  for (let position = 2; position + 4 <= source.size; ) {
    if ((await reader.at(position)) !== 255) {
      position++;
      continue;
    }
    while (position < source.size && (await reader.at(position)) === 255) position++;
    if (position >= source.size) break;
    const marker = (await reader.at(position++))!;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 1) {
      if (marker === 0xd9) break;
      continue;
    }
    if (position + 2 > source.size) break;
    const length = ((await reader.at(position))! << 8) | (await reader.at(position + 1))!;
    if (length < 2 || position + length > source.size) break;
    if (marker === 0xfe) {
      const decoder = new TextDecoder(); let comment = "";
      for (let offset = 0; offset < length - 2; offset += 4096) {
        const payload = await payloadBytes(reader, position + 2 + offset, Math.min(4096, length - 2 - offset));
        comment += decoder.decode(payload, {stream:true});
      }
      state.properties ??= {};
      state.properties.comment = (state.properties.comment ?? "") + comment + decoder.decode();
    }
    if (
      marker === 0xdb ||
      marker === 0xda ||
      marker === 0xe0 ||
      marker === 0xed || marker === 0xe2 || marker === 0xe1 ||
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2
    ) {
      const payload = await payloadBytes(
        reader,
        position + 2,
        Math.min(length - 2, marker === 0xe0 ? 12 : marker === 0xed || marker === 0xe2 || marker === 0xe1 || marker === 0xdb ? 65533 : 6 + 255 * 3)
      );
      if (applyJpegMetadata(state, marker, payload)) break;
    }
    position += length;
  }
  signal.throwIfAborted();
  const { width, height, channels, isProgressive, density, orientation } = state;
  if (width <= 0 || height <= 0) throw new Error("Invalid JPEG dimensions");
  return {
    ...(state.properties === undefined ? {} : {properties: state.properties}),
    ...(state.icc === undefined ? {} : {icc: state.icc}),
    ...(state.iptc === undefined ? {} : {iptc: state.iptc}),
    ...(state.app1 === undefined ? {} : {app1: state.app1}),
    ...(state.photoshop === undefined ? {} : {photoshop: state.photoshop}),
    ...(state.exif === undefined ? {} : {exif: state.exif}),
    ...(state.xmp === undefined ? {} : {xmp: state.xmp}),
    format: "jpeg",
    ...(state.jpegSamplingFactor === undefined ? {} : { jpegSamplingFactor: state.jpegSamplingFactor }),
    width,
    height,
    space: channels === 1 ? "b-w" : channels === 4 ? "cmyk" : "srgb",
    channels,
    depth: "uchar",
    density,
    ...(state.resolution ? {resolution: state.resolution} : {}),
    ...(state.magickUnits === undefined ? {} : { magickUnits: state.magickUnits }),
    hasAlpha: false,
    ...(orientation === undefined ? {} : { orientation }),
    ...(state.quality === undefined ? {} : { quality: state.quality }),
    isProgressive,
    size: source.size
  };
}
export async function decodeJpegToStorage(
  source: ImageByteSource,
  storage: ImageByteStorage,
  signal: AbortSignal,
  options?: SharpInputOptions,
  tiffColor?: (y:number,cb:number,cr:number)=>number
): Promise<StoredRgbaImage> {
  const scratchCoeffs = new Int32Array(64);
  const reader = new SourceBytes(source, signal, "JPEG"),
    window = new EntropyWindow(source, signal),
    cache = new BackingCache(storage, signal);
  const meta = await readJpegMetadataFromSource(source, signal);
  checkLimitInputPixels(meta.width, meta.height, options);
  async function retainJpeg(width: number, height: number, pixels: number): Promise<StoredRgbaImage["storedJpegSource"]> {
    if (width !== meta.width || height !== meta.height || meta.space === "cmyk") return undefined;
    const end = await source.read(source.size - 2, 2, { signal });
    signal.throwIfAborted();
    if (end.length !== 2 || end[0] !== 255 || end[1] !== 217) return undefined;
    const hash = jpegSourceHash(meta), length = width * height * 4;
    try {
    for (let offset = 0; offset < length; offset += 4096) {
      signal.throwIfAborted(); if (offset % 65536 === 0) await defaultRuntime.yieldTurn(signal);
      const count = Math.min(4096, length - offset), bytes = await storage.read(pixels + offset, count, { signal });
      signal.throwIfAborted(); if (bytes.length !== count) throw new Error("Truncated JPEG pixel backing");
      hash.update(bytes);
    }
    const position = storage.allocate(source.size);
    for (let offset = 0; offset < source.size; offset += 4096) {
      signal.throwIfAborted(); if (offset % 65536 === 0) await defaultRuntime.yieldTurn(signal);
      const count = Math.min(4096, source.size - offset), bytes = await source.read(offset, count, { signal });
      signal.throwIfAborted(); if (bytes.length !== count) throw new Error("Truncated JPEG source");
      await storage.write(position + offset, bytes, { signal });
    }
    return { position, length: source.size, pixelHash: bytesToHex(hash.digest()), width, height, space: meta.space };
    } finally { hash.destroy(); }
  }


  const tables = new JpegTables();
  const { quantTables, dcTrees, acTrees } = tables;

  let width = 0;
  let height = 0;
  let scaleDenom = 1;
  let blockStep = 8;
  let outWidth = 0;
  let outHeight = 0;
  let useStripDecode = false;
  const colorEncoding = new JpegColorEncoding();
  let outRgba: Region | undefined;
  let storedHueSamples: number | undefined;
  let maxH = 1;
  let maxV = 1;
  let mcusX = 0;
  let mcusY = 0;
  const components: StoredComponent[] = [];

  async function writeRows(yStart: number, yEnd: number, strip: boolean): Promise<void> {
    const width = outWidth, height = outHeight;
    let work = 0;
    const span = storedHueSamples !== undefined ? 128 : 1024;
    for (let y = yStart; y < yEnd; y++) {
      for (let xStart = 0; xStart < width; xStart += span) {
        const xEnd = Math.min(width, xStart + span);
        const planes: Uint8Array[] = [];
        for (const comp of components) {
          const sampling = jpegRowSampling(xStart, xEnd, y, width, height, comp.h * comp.step / blockStep, comp.v * comp.step / blockStep, maxH, maxV, options?.jpegFancyUpsampling !== false && blockStep !== 1);
          const stride = comp.blocksX * comp.step;
          const pixels = strip ? comp.stripPixels! : comp.pixels!;
          const row = strip ? sampling.row % (comp.v * comp.step * 3) : sampling.row;
          const neighbor = strip ? sampling.neighbor % (comp.v * comp.step * 3) : sampling.neighbor;
          const count = sampling.end - sampling.start;
          const top = await pixels.read(row * stride + sampling.start, count);
          const adjacent = sampling.neighbor === sampling.row ? top : await pixels.read(neighbor * stride + sampling.start, count);
          planes.push(jpegUpsampleRow(top, adjacent, sampling, xStart, xEnd));
        }
        const rgba = new Uint8Array((xEnd - xStart) * 4);
        const inks = storedHueSamples !== undefined ? new Float64Array(rgba.length) : undefined;
        for (let x = 0; x < xEnd - xStart; x++) {
          const yVal = planes[0]![x]!;
          const cbVal = planes.length >= 3 ? planes[1]![x]! - 128 : 0;
          const crVal = planes.length >= 3 ? planes[2]![x]! - 128 : 0;
          const kVal = planes[3]?.[x];
          const rgb = tiffColor ? tiffColor(yVal, cbVal, crVal) : jpegColor(yVal, cbVal, crVal, kVal, true, colorEncoding.rgb, colorEncoding.adobeTransform);
          rgba[x * 4] = rgb & 255; rgba[x * 4 + 1] = (rgb >>> 8) & 255; rgba[x * 4 + 2] = rgb >>> 16; rgba[x * 4 + 3] = 255;
          if (inks && kVal !== undefined) inks.set(jpegCmyk(yVal, cbVal, crVal, kVal, colorEncoding.adobeTransform), x * 4);
        }
        await outRgba!.write((y * width + xStart) * 4, rgba);
        if (inks && storedHueSamples !== undefined) await storage.write(storedHueSamples + (y * width + xStart) * 32, new Uint8Array(inks.buffer), { signal });
        work += xEnd - xStart;
        if (work >= 16384) { await defaultRuntime.yieldTurn(signal); work = 0; }
      }
    }
  }

  let pos = 2;
  while (pos + 2 <= source.size) {
    if ((await reader.at(pos)) !== 0xff) {
      pos++;
      continue;
    }
    while (pos < source.size && (await reader.at(pos)) === 0xff) pos++;
    if (pos >= source.size) break;
    const marker = (await reader.at(pos))!;
    pos++;
    if (marker === 0xd9) break;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (pos + 2 > source.size) break;
    const segLen = ((await reader.at(pos))! << 8) | (await reader.at(pos + 1))!;
    if (segLen < 2 || pos + segLen > source.size) break;
    if (![0xdb, 0xc4, 0xdd, 0xc0, 0xc1, 0xc2, 0xda, 0xe0, 0xee].includes(marker)) {
      pos += segLen;
      continue;
    }
    const payload = await payloadBytes(reader, pos + 2, segLen - 2);

    colorEncoding.read(marker, payload);
    if (tables.read(marker, payload)) {
      pos += segLen;
      continue;
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const frame = readJpegFrame(
        payload,
        meta.isProgressive ?? false,
        options,
        scaleDenom,
        blockStep
      );
      ({
        width,
        height,
        outWidth,
        outHeight,
        maxH,
        maxV,
        mcusX,
        mcusY,
        useStripDecode,
        scaleDenom,
        blockStep
      } = frame);
      components.length = 0;
      components.push(...frame.components);
      checkLimitInputPixels(width, height, options);
      for (const comp of components) {
        comp.blocksX = mcusX * comp.h;
        comp.blocksY = mcusY * comp.v;
        if (meta.isProgressive) {
          comp.blocksFlat = await cache.allocate(comp.blocksX * comp.blocksY * 128);
        } else if (useStripDecode) {
          comp.stripPixels = await cache.allocate(comp.blocksX * comp.step * comp.v * comp.step * 3);
        } else {
          comp.pixels = await cache.allocate(comp.blocksX * comp.step * comp.blocksY * comp.step);
        }
      }
    } else if (marker === 0xda) {
      // SOS
      const scanCompsCount = payload[0]!;
      const scanComps: StoredComponent[] = [];
      for (let i = 0; i < scanCompsCount; i++) {
        const compId = payload[1 + i * 2]!;
        const tdta = payload[1 + i * 2 + 1]!;
        const comp = components.find((c) => c.id === compId);
        if (!comp) throw new Error("Unknown JPEG scan component");
        comp.dcId = tdta >>> 4;
        comp.acId = tdta & 0x0f;
        scanComps.push(comp);
      }
      if (!meta.isProgressive && scanCompsCount < components.length) {
        useStripDecode = false;
        for (const comp of components) {
          if (!comp.pixels) {
            comp.pixels = await cache.allocate(comp.blocksX * comp.step * comp.blocksY * comp.step);
          }
        }
      }
      if (useStripDecode && !outRgba) {
        outRgba = await cache.allocate(outWidth * outHeight * 4);
        if (meta.space === "cmyk") storedHueSamples = storage.allocate(outWidth * outHeight * 32);
      }
      const ssPos = 1 + scanCompsCount * 2;
      const spectralStart = payload[ssPos] ?? 0;
      const spectralEnd = payload[ssPos + 1] ?? 63;
      const ahAl = payload[ssPos + 2] ?? 0;
      const approxHigh = ahAl >>> 4;
      const approxLow = ahAl & 0x0f;

      // Decode entropy-coded data starting after SOS segment
      const scan = createJpegScan(
        (position) => window.at(position),
        source.size,
        pos + segLen,
        dcTrees,
        acTrees,
        spectralStart,
        spectralEnd,
        approxHigh,
        approxLow
      );
      const blockOut = new Uint8Array(256);
      const decodeAndStoreBaselineBlock = async (
        comp: StoredComponent,
        bx: number,
        by: number
      ): Promise<void> => {
        await window.prepare(scan.position);
        const blockStep = comp.step;
        const maxK = scan.decodeBaseline(comp, scratchCoeffs);
        const quant = quantTables[comp.qId];
        if (!quant) throw new Error("Missing JPEG quantization table");
        idctScaledBlock(scratchCoeffs, quant, blockOut, maxK, blockStep);
        const stride = comp.blocksX * comp.step;
        const dst = useStripDecode ? comp.stripPixels! : comp.pixels!;
        const baseRow = (useStripDecode ? by % (comp.v * 3) : by) * blockStep;
        const baseCol = bx * blockStep;
        for (let y = 0; y < blockStep; y++) {
          const dstOff = (baseRow + y) * stride + baseCol;
          const srcOff = y * blockStep;
          await dst.write(dstOff, blockOut.subarray(srcOff, srcOff + blockStep));
        }
      };

      let mcuCounter = 0;
      let restartCounter = 0;
      const consumeRestart = async (): Promise<void> => {
        let scanPos = scan.position;
        if ((await reader.at(scanPos++)) !== 0xff) throw new Error("Missing JPEG restart marker");
        while ((await reader.at(scanPos)) === 0xff) scanPos++;
        if ((await reader.at(scanPos++)) !== 0xd0 + (restartCounter % 8))
          throw new Error("Invalid JPEG restart sequence");
        restartCounter++;
        for (const comp of scanComps) comp.dcPred = 0;
        scan.restart(scanPos);
      };
      if (
        scanComps.length === 1 &&
        (spectralStart > 0 || (scanCompsCount === 1 && components.length > 1))
      ) {
        const comp = scanComps[0]!;
        const blocksCols = Math.ceil(width / (8 * (maxH / comp.h)));
        const blocksRows = Math.ceil(height / (8 * (maxV / comp.v)));
        for (let by = 0; by < blocksRows; by++) {
          for (let bx = 0; bx < blocksCols; bx++) {
            if (
              tables.restartInterval > 0 &&
              mcuCounter > 0 &&
              mcuCounter % tables.restartInterval === 0
            ) {
              await consumeRestart();
            }
            if (meta.isProgressive) {
              const off = (by * comp.blocksX + bx) * 64;
              await window.prepare(scan.position);
              const block = await comp.blocksFlat!.coefficients(off * 2);
              scan.decodeProgressive(comp, block);
              await comp.blocksFlat!.storeCoefficients(off * 2, block);
            } else {
              await decodeAndStoreBaselineBlock(comp, bx, by);
            }
            mcuCounter++;
          }
        }
      } else {
        const mcuRowH = maxV * blockStep;
        for (let my = 0; my < mcusY; my++) {
          for (let mx = 0; mx < mcusX; mx++) {
            if (
              tables.restartInterval > 0 &&
              mcuCounter > 0 &&
              mcuCounter % tables.restartInterval === 0
            ) {
              await consumeRestart();
            }
            for (const comp of scanComps) {
              for (let vy = 0; vy < comp.v; vy++) {
                for (let hx = 0; hx < comp.h; hx++) {
                  const bx = mx * comp.h + hx;
                  const by = my * comp.v + vy;
                  if (meta.isProgressive) {
                    const off = (by * comp.blocksX + bx) * 64;
                    await window.prepare(scan.position);
                    const block = await comp.blocksFlat!.coefficients(off * 2);
                    scan.decodeProgressive(comp, block);
                    await comp.blocksFlat!.storeCoefficients(off * 2, block);
                  } else {
                    await decodeAndStoreBaselineBlock(comp, bx, by);
                  }
                }
              }
            }
            mcuCounter++;
          }
          if (useStripDecode && outRgba) {
            // Delay conversion until the following strip supplies the bottom halo.
            if (my > 0) await writeRows((my - 1) * mcuRowH, Math.min(outHeight, my * mcuRowH), true);
            if (my === mcusY - 1) await writeRows(my * mcuRowH, outHeight, true);
          }
        }
      }

      pos = scan.position;
      continue;
    }
    pos += segLen;
  }

  if (useStripDecode && outRgba) {
    await cache.flush();
    return {
      width: outWidth,
      height: outHeight,
      position: outRgba.position,
      storedJpegSource: await retainJpeg(outWidth, outHeight, outRgba.position),
      ...(storedHueSamples === undefined ? {} : { storedHueSamples }),
      format: "jpeg",
      space: meta.space,
      channels: meta.channels,
      depth: "uchar",
      density: meta.density,
      ...(meta.jpegSamplingFactor === undefined ? {} : { jpegSamplingFactor: meta.jpegSamplingFactor }),
      ...(meta.quality === undefined ? {} : { quality: meta.quality }),
      ...(meta.resolution ? {resolution: meta.resolution} : {}),
      ...(meta.magickUnits === undefined ? {} : { magickUnits: meta.magickUnits }),
      hasAlpha: false,
      ...(meta.properties === undefined ? {} : {properties: meta.properties}),
      ...(meta.icc === undefined ? {} : {icc: meta.icc}),
      ...(meta.iptc === undefined ? {} : {iptc: meta.iptc}),
      ...(meta.app1 === undefined ? {} : {app1: meta.app1}),
      ...(meta.photoshop === undefined ? {} : {photoshop: meta.photoshop}),
      ...(meta.exif === undefined ? {} : {exif: meta.exif}),
      ...(meta.xmp === undefined ? {} : {xmp: meta.xmp}),
      ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {}),
      ...(meta.isProgressive !== undefined ? { isProgressive: meta.isProgressive } : {})
    };
  }

  for (const comp of components) {
    const blockStep = comp.step;
    if (!meta.isProgressive && comp.pixels) {
      continue;
    }
    const pixels = await cache.allocate(comp.blocksX * comp.step * comp.blocksY * comp.step);
    const blockOut = new Uint8Array(blockStep * blockStep);
    const quant = quantTables[comp.qId];
    if (!quant) throw new Error("Missing JPEG quantization table");
    const blocksFlat = comp.blocksFlat!;
    for (let by = 0; by < comp.blocksY; by++) {
      for (let bx = 0; bx < comp.blocksX; bx++) {
        const off = (by * comp.blocksX + bx) * 64;
        idctScaledBlock(await blocksFlat.coefficients(off * 2), quant, blockOut, 63, blockStep);
        for (let y = 0; y < blockStep; y++) {
          const dstOffset = (by * blockStep + y) * (comp.blocksX * comp.step) + bx * blockStep;
          for (let x = 0; x < blockStep; x++) {
            await pixels.set(dstOffset + x, blockOut[y * blockStep + x]!);
          }
        }
      }
    }
    comp.pixels = pixels;
  }

  if (options?.jpegSize) { width = outWidth; height = outHeight; }
  else { outWidth = width; outHeight = height; }
  outRgba = await cache.allocate(width * height * 4);
  if (meta.space === "cmyk") storedHueSamples = storage.allocate(width * height * 32);
  await writeRows(0, height, false);
  const rgba = outRgba;

  await cache.flush();
  return {
    width,
    height,
    position: rgba.position,
    storedJpegSource: await retainJpeg(width, height, rgba.position),
    ...(storedHueSamples === undefined ? {} : { storedHueSamples }),
    format: "jpeg",
    space: meta.space,
    channels: meta.channels,
    depth: "uchar",
    density: meta.density,
    ...(meta.jpegSamplingFactor === undefined ? {} : { jpegSamplingFactor: meta.jpegSamplingFactor }),
    ...(meta.quality === undefined ? {} : { quality: meta.quality }),
    ...(meta.resolution ? {resolution: meta.resolution} : {}),
    ...(meta.magickUnits === undefined ? {} : { magickUnits: meta.magickUnits }),
    hasAlpha: false,
    ...(meta.properties === undefined ? {} : {properties: meta.properties}),
    ...(meta.icc === undefined ? {} : {icc: meta.icc}),
    ...(meta.iptc === undefined ? {} : {iptc: meta.iptc}),
    ...(meta.app1 === undefined ? {} : {app1: meta.app1}),
    ...(meta.photoshop === undefined ? {} : {photoshop: meta.photoshop}),
    ...(meta.exif === undefined ? {} : {exif: meta.exif}),
    ...(meta.xmp === undefined ? {} : {xmp: meta.xmp}),
    ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {}),
    ...(meta.isProgressive !== undefined ? { isProgressive: meta.isProgressive } : {})
  };
}
