import type { StoredRgbaImage, ImageDelayReader, RgbaColor } from "@poe-code/image-ast/portable";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";

import type { LookupInterpolation } from "./sequence-kernel.js";
import type { MetaChannels } from "./combine-meta.js";

import type { MagickResizeKernel } from "./resize-kernel.js";

export const magickInput = Symbol("magickInput");
export interface MagickFormatContext {
    ping?: boolean;
    tainted?: boolean;
    identifyDepths?: readonly number[];
    blackPointCompensation?: boolean | undefined;
    exifTextProperties?: Record<string, string>;
    filePath?: string;
    summaryFilename?: string;
    inputFormat?: string;
    inputType?: string;
    outputFilePath?: string;
    originalInput?: string;
    byteLen?: number;
    blobSize?: number;
    mtimeMs?: number;
    originalWidth?: number;
    originalHeight?: number;
    tileGeometry?: { width: number; height: number; x: number; y: number };
    sceneIdx?: number;
    outputScene?: number;
    listIndex?: number;
    sceneCount?: number;
    quality?: number;
    intensity?: string;
    resizeKernel?: MagickResizeKernel | undefined;
    borderColor?: RgbaColor;
    fuzz?: number;
    trimEdges?: string | undefined;
    trimPercentBackground?: number | undefined;
    trimBackgroundColor?: RgbaColor | undefined;
    precision?: number;
    interpolation?: LookupInterpolation | undefined;
    ticksPerSecond?: number;
    delayTicks?: number;
    interlace?: string;
    compression?: string;
    imageType?: "Bilevel" | "Grayscale" | "GrayscaleAlpha" | undefined;
    channelMask?: { r: boolean; g: boolean; b: boolean; a: boolean; k?: boolean; meta?: number[]; default: boolean } | undefined;
    channelSelection?: { r: boolean; g: boolean; b: boolean; a: boolean; k?: boolean } | undefined;
}
export type StoredMagickImage = StoredRgbaImage & MetaChannels & { [magickInput]?: MagickFormatContext; geometry?: string | undefined; alphaBlend?: boolean | undefined; alphaSeparate?: boolean | undefined };
interface DelayRegion { position: number; length: number }
interface FrameRecord { image: Omit<StoredMagickImage, "delay" | "storedDelay" | "app1" | "photoshop" | "icc" | "iptc" | "exif" | "xmp" | "gifApplications" | "pngPalette">; pngPalette?: { bytes: DelayRegion; depth: number; transparency?: DelayRegion }; source?: MagickFormatContext; delays?: DelayRegion; profiles?: Partial<Record<"app1" | "photoshop" | "icc" | "iptc" | "exif" | "xmp", DelayRegion>>; gifApplications?: Record<string, DelayRegion> }

/** Immutable frame records and frame indices live in caller backing. */
export class StoredImageStack {
    private readonly indices: IntegerTable;
    private readonly frames: Map<number, StoredMagickImage>;
    private readonly records: WeakMap<StoredMagickImage, number>;
    private readonly delayRegions: WeakMap<object, DelayRegion>;
    private readonly byteRegions: WeakMap<Uint8Array, DelayRegion>;
    length = 0;
    constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal, parent?: StoredImageStack) {
        this.frames = parent?.frames ?? new Map();
        this.records = parent?.records ?? new WeakMap();
        this.delayRegions = parent?.delayRegions ?? new WeakMap();
        this.byteRegions = parent?.byteRegions ?? new WeakMap();
        this.indices = new IntegerTable(storage);
    }
    private cache(position: number, image: StoredMagickImage): void {
        this.frames.delete(position);
        if (this.frames.size === 32) this.frames.delete(this.frames.keys().next().value!);
        this.frames.set(position, image); this.records.set(image, position);
    }
    private async retainBytes(bytes: Uint8Array): Promise<DelayRegion> {
        const known = this.byteRegions.get(bytes);
        if (known) return known;
        const region = { position: this.storage.allocate(bytes.length), length: bytes.length };
        for (let offset = 0; offset < bytes.length; offset += 4096) {
            await yieldTurn(this.signal);
            await this.storage.write(region.position + offset, bytes.subarray(offset, offset + 4096));
        }
        this.byteRegions.set(bytes, region);
        return region;
    }
    private async readBytes(region: DelayRegion): Promise<Uint8Array> {
        const bytes = new Uint8Array(region.length);
        for (let offset = 0; offset < bytes.length; offset += 4096) {
            await yieldTurn(this.signal);
            bytes.set(await this.storage.read(region.position + offset, Math.min(4096, bytes.length - offset)), offset);
        }
        this.byteRegions.set(bytes, region);
        return bytes;
    }
    private async retain(image: StoredMagickImage): Promise<number> {
        const known = this.records.get(image);
        if (known !== undefined) return known;
        const { delay, storedDelay, app1, photoshop, icc, iptc, exif, xmp, gifApplications, pngPalette, ...metadata } = image, source = storedDelay ?? delay;
        let delays = source ? this.delayRegions.get(source) : undefined;
        if (source && !delays) {
            delays = { position: this.storage.allocate(source.length * 9), length: source.length };
            for (let start = 0; start < source.length; start += 512) {
                await yieldTurn(this.signal);
                const count = Math.min(512, source.length - start), bytes = new Uint8Array(count * 9), view = new DataView(bytes.buffer);
                for (let i = 0; i < count; i++) {
                    const value = storedDelay ? await storedDelay.at(start + i, { signal: this.signal }) : delay![start + i];
                    if (value !== undefined) { bytes[i * 9] = 1; view.setFloat64(i * 9 + 1, value, true); }
                }
                await this.storage.write(delays.position + start * 9, bytes);
            }
            this.delayRegions.set(source, delays);
        }
        const profiles: Partial<Record<"app1" | "photoshop" | "icc" | "iptc" | "exif" | "xmp", DelayRegion>> = {};
        for (const [name, bytes] of Object.entries({ app1, photoshop, icc, iptc, exif, xmp })) {
            if (!bytes) continue;
            profiles[name as "app1" | "photoshop" | "icc" | "iptc" | "exif" | "xmp"] = await this.retainBytes(bytes);
        }
        const applications: Record<string, DelayRegion> = {};
        for (const [name, bytes] of Object.entries(gifApplications ?? {})) {
            const region = { position: this.storage.allocate(bytes.length), length: bytes.length };
            for (let offset = 0; offset < bytes.length; offset += 4096) {
                await yieldTurn(this.signal);
                await this.storage.write(region.position + offset, bytes.subarray(offset, offset + 4096));
            }
            applications[name] = region;
        }
        const palette = pngPalette ? { depth: pngPalette.depth, bytes: await this.retainBytes(pngPalette.bytes),
            ...(pngPalette.transparency ? { transparency: await this.retainBytes(pngPalette.transparency) } : {}) } : undefined;
        const record: FrameRecord = { image: metadata, ...(palette ? { pngPalette: palette } : {}), ...(gifApplications ? { gifApplications: applications } : {}), profiles, ...(image[magickInput] ? { source: image[magickInput] } : {}), ...(delays ? { delays } : {}) };
        const text = JSON.stringify(record), encoder = new TextEncoder(), position = this.storage.allocate(8);
        let size = 0;
        for (let offset = 0; offset < text.length;) {
            await yieldTurn(this.signal);
            const bytes = new Uint8Array(4096), { read, written } = encoder.encodeInto(text.slice(offset, offset + 4097), bytes);
            await this.storage.write(this.storage.allocate(written), bytes.subarray(0, written));
            offset += read; size += written;
        }
        const header = new Uint8Array(8); new DataView(header.buffer).setFloat64(0, size, true);
        await this.storage.write(position, header); this.cache(position, image);
        return position;
    }
    private async read(position: number): Promise<StoredMagickImage> {
        const cached = this.frames.get(position);
        if (cached) { this.cache(position, cached); return cached; }
        const header = await this.storage.read(position, 8), size = new DataView(header.buffer, header.byteOffset, header.byteLength).getFloat64(0, true);
        if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid stored frame record");
        const decoder = new TextDecoder(); let text = "";
        for (let offset = 0; offset < size; offset += 4096) {
            await yieldTurn(this.signal);
            text += decoder.decode(await this.storage.read(position + 8 + offset, Math.min(4096, size - offset)), { stream: true });
        }
        const record = JSON.parse(text + decoder.decode()) as FrameRecord;
        const image: StoredMagickImage = { ...record.image,
            ...(record.image.gifCommentBytes ? { gifCommentBytes: Uint8Array.from(Object.values(record.image.gifCommentBytes)) } : {}),
            ...(record.source ? { [magickInput]: record.source } : {}) };
        if (record.pngPalette) {
            const palette = record.pngPalette;
            Object.assign(image, { pngPalette: { depth: palette.depth, bytes: await this.readBytes(palette.bytes),
                ...(palette.transparency ? { transparency: await this.readBytes(palette.transparency) } : {}) } });
        }
        if (record.gifApplications) {
            const gifApplications: Record<string, Uint8Array> = {};
            for (const [name, region] of Object.entries(record.gifApplications)) {
                const bytes = new Uint8Array(region.length);
                for (let offset = 0; offset < bytes.length; offset += 4096) {
                    await yieldTurn(this.signal);
                    bytes.set(await this.storage.read(region.position + offset, Math.min(4096, bytes.length - offset)), offset);
                }
                gifApplications[name] = bytes;
            }
            Object.assign(image, { gifApplications });
        }
        for (const [name, region] of Object.entries(record.profiles ?? {})) {
            Object.assign(image, { [name]: await this.readBytes(region) });
        }
        if (record.delays) {
            const region = record.delays, storage = this.storage, signal = this.signal;
            const reader: ImageDelayReader = { length: region.length, async at(index, options) {
                signal.throwIfAborted(); options?.signal?.throwIfAborted();
                if (!Number.isSafeInteger(index) || index < 0 || index >= region.length) return;
                const bytes = await storage.read(region.position + index * 9, 9);
                signal.throwIfAborted(); options?.signal?.throwIfAborted();
                return bytes[0] ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(1, true) : undefined;
            } };
            Object.assign(image, { storedDelay: reader }); this.delayRegions.set(reader, region);
        }
        this.cache(position, image); return image;
    }
    async get(index: number): Promise<StoredMagickImage | undefined> {
        this.signal.throwIfAborted();
        if (!Number.isSafeInteger(index) || index < 0 || index >= this.length) return;
        const position = await this.indices.get(BigInt(index));
        if (position === undefined) throw new Error("Missing stored frame");
        return this.read(Number(position));
    }
    async push(image: StoredMagickImage): Promise<void> {
        this.signal.throwIfAborted();
        await this.indices.set(BigInt(this.length), BigInt(await this.retain(image))); this.length++;
    }
    async set(index: number, image: StoredMagickImage): Promise<void> {
        this.signal.throwIfAborted();
        if (!Number.isSafeInteger(index) || index < 0 || index >= this.length) throw new RangeError("Invalid frame index");
        await this.indices.set(BigInt(index), BigInt(await this.retain(image)));
    }
    async swap(first: number, second: number): Promise<void> {
        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second) || first === second || first < 0 || second < 0 || first >= this.length || second >= this.length) return;
        const a = (await this.indices.get(BigInt(first)))!, b = (await this.indices.get(BigInt(second)))!;
        await this.indices.set(BigInt(first), b); await this.indices.set(BigInt(second), a);
    }
    async remove(indices: Iterable<number>): Promise<void> {
        const removed = new IntegerTable(this.storage);
        let work = 0;
        for (const index of indices) if (index >= 0 && index < this.length) { if (++work % 128 === 0) await yieldTurn(this.signal); await removed.set(BigInt(index), 1n); }
        let next = 0;
        for (let index = 0; index < this.length; index++) {
            if (index % 128 === 0) await yieldTurn(this.signal);
            if (await removed.get(BigInt(index))) continue;
            if (next !== index) await this.indices.set(BigInt(next), (await this.indices.get(BigInt(index)))!);
            next++;
        }
        this.length = next;
    }
}
