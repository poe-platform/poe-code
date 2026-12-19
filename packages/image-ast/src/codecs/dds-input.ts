import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { defaultRuntime } from "@poe-code/compression";

export function isDdsBytes(bytes: Uint8Array): boolean {
    return bytes[0] === 0x44 && bytes[1] === 0x44 && bytes[2] === 0x53 && bytes[3] === 0x20;
}

function readDdsHeader(bytes: Uint8Array, size: number): { metadata: ImageMetadata; pitch: number | undefined; blockSize: number } {
    if (!isDdsBytes(bytes) || bytes.length < 128) throw new Error("Invalid DDS header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(4, true) !== 124 || view.getUint32(76, true) !== 32) throw new Error("Invalid DDS header");
    const flags = view.getUint32(80, true);
    const compressed = !!(flags & 4);
    const fourCC = view.getUint32(84, true), blockSize = fourCC === 0x35545844 ? 16 : 8;
    if (compressed && fourCC !== 0x31545844 && fourCC !== 0x35545844) throw new Error("Unsupported DDS compression (expected DXT1 or DXT5)");
    const hasAlpha = compressed ? blockSize === 16 : !!(flags & 1);
    if (!compressed && ((flags !== 0x40 && flags !== 0x41) || view.getUint32(88, true) !== 32 ||
        view.getUint32(92, true) !== 0xff || view.getUint32(96, true) !== 0xff00 ||
        view.getUint32(100, true) !== 0xff0000 || view.getUint32(104, true) !== (hasAlpha ? 0xff000000 : 0)))
        throw new Error("Unsupported DDS pixel format (expected 32-bit RGB or RGBA)");
    if (view.getUint32(112, true) & 0x20fe00) throw new Error("Unsupported DDS cube or volume texture");
    const width = view.getUint32(16, true), height = view.getUint32(12, true);
    if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid DDS dimensions");
    const pitch = compressed ? undefined : view.getUint32(8, true) & 8 ? view.getUint32(20, true) : width * 4;
    if (pitch !== undefined && pitch < width * 4) throw new Error("Invalid DDS pitch");
    const rasterSize = pitch === undefined ? Math.ceil(width / 4) * Math.ceil(height / 4) * blockSize : pitch * height;
    if (!Number.isSafeInteger(128 + rasterSize) || size - 128 < rasterSize) throw new Error("Truncated DDS raster");
    return { pitch, blockSize, metadata: { format: "dds", width, height, channels: hasAlpha ? 4 : 3, depth: "uchar", space: "srgb", hasAlpha, bitsPerSample: 8, density: 72, pages: 1, size } };
}

export function readDdsMetadata(bytes: Uint8Array, size = bytes.length): ImageMetadata {
    const { metadata, pitch } = readDdsHeader(bytes, size);
    if (pitch === undefined && !metadata.hasAlpha && hasTransparentPixels(bytes.subarray(128), metadata.width, metadata.height))
        return { ...metadata, hasAlpha: true, channels: 4 };
    return metadata;
}

function hasTransparentPixels(bytes: Uint8Array, width: number, height: number, startBlock = 0): boolean {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), columns = Math.ceil(width / 4);
    const blocks = Math.min(Math.floor(bytes.length / 8), columns * Math.ceil(height / 4) - startBlock);
    for (let block = 0; block < blocks; block++) {
        if (view.getUint16(block * 8, true) > view.getUint16(block * 8 + 2, true)) continue;
        const indices = view.getUint32(block * 8 + 4, true);
        const x = (startBlock + block) % columns * 4, y = Math.floor((startBlock + block) / columns) * 4;
        for (let row = 0; row < Math.min(4, height - y); row++) for (let column = 0; column < Math.min(4, width - x); column++)
            if (((indices >>> ((row * 4 + column) * 2)) & 3) === 3) return true;
    }
    return false;
}

export async function readDdsMetadataFromSource(source: ImageByteSource, signal: AbortSignal): Promise<ImageMetadata> {
    signal.throwIfAborted();
    const { metadata, pitch } = readDdsHeader(await source.read(0, Math.min(128, source.size), { signal }), source.size);
    signal.throwIfAborted();
    if (pitch !== undefined || metadata.hasAlpha) return metadata;
    const blocks = Math.ceil(metadata.width / 4) * Math.ceil(metadata.height / 4);
    for (let block = 0; block < blocks; block += 1024) {
        await defaultRuntime.yieldTurn(signal);
        const length = Math.min(1024, blocks - block) * 8;
        const bytes = await source.read(128 + block * 8, length, { signal });
        if (bytes.length !== length) throw new Error("Truncated DDS raster");
        if (hasTransparentPixels(bytes, metadata.width, metadata.height, block)) return { ...metadata, hasAlpha: true, channels: 4 };
    }
    return metadata;
}

// BC3 adds eight bytes of alpha endpoints/selectors before the BC1 color block.
function decodeBlock(bytes: Uint8Array): Uint8Array {
    const dxt5 = bytes.length === 16;
    if (!dxt5 && bytes.length !== 8) throw new Error("Truncated DDS raster");
    const view = new DataView(bytes.buffer, bytes.byteOffset + (dxt5 ? 8 : 0), 8);
    const first = view.getUint16(0, true), second = view.getUint16(2, true);
    const palette = new Uint8Array(16);
    for (const [index, value] of [first, second].entries()) {
        const r = value >>> 11, g = (value >>> 5) & 63, b = value & 31;
        palette.set([(r << 3) | (r >>> 2), (g << 2) | (g >>> 4), (b << 3) | (b >>> 2), 255], index * 4);
    }
    for (let channel = 0; channel < 3; channel++) {
        const a = palette[channel]!, b = palette[channel + 4]!;
        palette[8 + channel] = dxt5 || first > second ? Math.floor((2 * a + b) / 3) : Math.floor((a + b) / 2);
        palette[12 + channel] = dxt5 || first > second ? Math.floor((a + 2 * b) / 3) : 0;
    }
    palette[11] = 255;
    palette[15] = dxt5 || first > second ? 255 : 0;
    const alpha = new Uint8Array(8);
    if (dxt5) {
        alpha[0] = bytes[0]!;
        alpha[1] = bytes[1]!;
        const steps = alpha[0]! > alpha[1]! ? 7 : 5;
        for (let i = 1; i < steps; i++) alpha[i + 1] = Math.floor(((steps - i) * alpha[0]! + i * alpha[1]!) / steps);
        if (steps === 5) { alpha[6] = 0; alpha[7] = 255; }
    }
    const indices = view.getUint32(4, true), data = new Uint8Array(64);
    for (let pixel = 0; pixel < 16; pixel++) {
        const index = ((indices >>> (pixel * 2)) & 3) * 4;
        data.set(palette.subarray(index, index + 4), pixel * 4);
        if (dxt5) {
            const offset = 2 + Math.floor(pixel / 8) * 3;
            const selectors = bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
            data[pixel * 4 + 3] = alpha[(selectors >>> ((pixel % 8) * 3)) & 7]!;
        }
    }
    return data;
}

export function decodeDdsImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, pitch, blockSize } = readDdsHeader(bytes, bytes.length);
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const { width, height } = metadata, data = new Uint8Array(width * height * 4);
    if (pitch !== undefined) {
        for (let y = 0; y < height; y++) data.set(bytes.subarray(128 + y * pitch, 128 + y * pitch + width * 4), y * width * 4);
        if (!metadata.hasAlpha) for (let i = 3; i < data.length; i += 4) data[i] = 255;
        return { ...metadata, data };
    }
    let offset = 128;
    for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) {
        const block = decodeBlock(bytes.subarray(offset, offset + blockSize));
        offset += blockSize;
        for (let row = 0; row < Math.min(4, height - y); row++)
            data.set(block.subarray(row * 16, row * 16 + Math.min(4, width - x) * 4), ((y + row) * width + x) * 4);
    }
    const hasAlpha = metadata.hasAlpha || data.some((value, index) => index % 4 === 3 && value === 0);
    return { ...metadata, hasAlpha, channels: hasAlpha ? 4 : 3, data };
}

export async function decodeDdsToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const { metadata, pitch, blockSize } = readDdsHeader(await source.read(0, Math.min(128, source.size), { signal }), source.size);
    signal.throwIfAborted();
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const { width, height } = metadata, position = storage.allocate(width * height * 4);
    if (pitch !== undefined) {
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 1024) {
            await defaultRuntime.yieldTurn(signal);
            const length = Math.min(1024, width - x) * 4;
            const bytes = await source.read(128 + y * pitch + x * 4, length, { signal });
            signal.throwIfAborted();
            if (bytes.length !== length) throw new Error("Truncated DDS raster");
            // The source may lend its bytes; only the RGB padding byte needs changing.
            const data = metadata.hasAlpha ? bytes : new Uint8Array(bytes);
            if (!metadata.hasAlpha) for (let i = 3; i < data.length; i += 4) data[i] = 255;
            await storage.write(position + (y * width + x) * 4, data, { signal });
            signal.throwIfAborted();
        }
        return { ...metadata, position };
    }
    const columns = Math.ceil(width / 4);
    let hasAlpha = metadata.hasAlpha;
    for (let y = 0; y < height; y += 4) for (let column = 0; column < columns; column += 128) {
        await defaultRuntime.yieldTurn(signal);
        const count = Math.min(128, columns - column);
        const bytes = await source.read(128 + (y / 4 * columns + column) * blockSize, count * blockSize, { signal });
        signal.throwIfAborted();
        if (bytes.length !== count * blockSize) throw new Error("Truncated DDS raster");
        const rowLength = Math.min(count * 4, width - column * 4) * 4;
        const rows = new Uint8Array(rowLength * 4);
        for (let i = 0; i < count; i++) {
            const block = decodeBlock(bytes.subarray(i * blockSize, (i + 1) * blockSize));
            const length = Math.min(16, rowLength - i * 16);
            for (let row = 0; row < 4; row++) rows.set(block.subarray(row * 16, row * 16 + length), row * rowLength + i * 16);
        }
        for (let row = 0; row < Math.min(4, height - y); row++) {
            if (!hasAlpha && rows.subarray(row * rowLength, (row + 1) * rowLength).some((value, index) => index % 4 === 3 && value === 0)) hasAlpha = true;
            await storage.write(position + ((y + row) * width + column * 4) * 4, rows.subarray(row * rowLength, (row + 1) * rowLength), { signal });
            signal.throwIfAborted();
        }
    }
    return { ...metadata, hasAlpha, channels: hasAlpha ? 4 : 3, position };
}
