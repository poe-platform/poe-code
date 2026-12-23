import { resolveMagickPageGeometry } from "../magick-page-geometry.js";
import { miffBzipRaster } from "./miff-bzip-input.js";
import { createByteCodec } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import { miffLzma, type MiffRead } from "./miff-lzma.js";

export interface MiffHeader {
    metadata: ImageMetadata & { magickColorspace: string; disposal: number; metaChannelCount: number };
    offset: number;
    colors: number;
    pixelBytes: number;
    compression: string;
}

export function isMiffBytes(bytes: Uint8Array): boolean {
    return new TextDecoder().decode(bytes.subarray(0, 14)) === "id=ImageMagick";
}

export function* miffFrameHeader(size: number): Generator<MiffRead, MiffHeader, Uint8Array> {
    let offset = 0, text = "", quote = "";
    while (true) {
        const byte = (yield { offset: offset++, length: 1 })[0];
        if (byte === undefined) throw new Error("Truncated MIFF header");
        if (offset > 65536) throw new Error("MIFF header exceeds limit");
        const char = String.fromCharCode(byte);
        if (!quote && char === ":" && (yield { offset, length: 1 })[0] === 26) { offset++; break; }
        if (quote) { if (char === quote) quote = ""; }
        else if (char === "{") quote = "}";
        else if (char === '"' || char === "'") quote = char;
        text += char;
    }
    const fields = new Map<string, string>();
    const profileNames: string[] = [];
    let index = 0;
    while (index < text.length) {
        while (index < text.length && text.charCodeAt(index) <= 32) index++;
        const start = index;
        while (index < text.length && text[index] !== "=" && text.charCodeAt(index) > 32) index++;
        const key = text.slice(start, index);
        if (text[index] !== "=") { if (index === start) index++; continue; }
        index++;
        const delimiter = text[index] === "{" ? "}" : text[index] === '"' || text[index] === "'" ? text[index] : undefined;
        if (delimiter) index++;
        const valueStart = index;
        while (index < text.length && (delimiter ? text[index] !== delimiter : text.charCodeAt(index) > 32)) index++;
        const value = text.slice(valueStart, index);
        if (key === "profile") profileNames.push(value.toLowerCase());
        else fields.set(key, value);
        if (delimiter) index++;
    }
    // MIFF stores user properties alongside structural image fields.
    const properties = Object.fromEntries([...fields].filter(([key]) => ![
        "alpha-trait", "background-color", "blue-primary", "border-color", "channel-mask", "class",
        "colors", "colorspace", "columns", "compression", "delay", "depth", "dispose", "endian",
        "gamma", "gravity", "green-primary", "id", "iterations", "matte", "mattecolor", "montage",
        "number-channels", "number-meta-channels", "orientation", "page", "pixel-intensity", "profile",
        "quality", "quantum-format", "quantum:format", "red-primary", "rendering-intent", "resolution",
        "rows", "scene", "ticks-per-second", "tile-offset", "type", "units", "version", "white-point"
    ].includes(key.toLowerCase())));
    const width = Number(fields.get("columns")), height = Number(fields.get("rows")), depth = Number(fields.get("depth"));
    if (fields.get("id") !== "ImageMagick") throw new Error("Invalid MIFF signature");
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 || !Number.isSafeInteger(width * height * 44)) throw new Error("Invalid MIFF dimensions");
    const colorspace = fields.get("colorspace") ?? "sRGB", gray = colorspace === "Gray", cmyk = colorspace === "CMYK";
    const hasAlpha = fields.get("matte")?.toLowerCase() === "true" || fields.get("alpha-trait") === "Blend";
    const channels = cmyk ? hasAlpha ? 5 : 4 : gray ? hasAlpha ? 2 : 1 : hasAlpha ? 4 : 3;
    // ImageMagick reserves channel slots 10 through 63 for meta samples.
    const metaChannelCount = Number(fields.get("number-meta-channels") ?? 0);
    // This header count includes masks that MIFF does not serialize. Raster
    // stride comes from colorspace, alpha and meta channels instead.
    const declaredChannels = Number(fields.get("number-channels") ?? 0);
    const floating = fields.get("quantum:format") === "floating-point";
    const indexed = fields.get("class") === "PseudoClass", colors = Number(fields.get("colors") ?? 0);
    const sampleBytes = depth / 8, indexBytes = Math.max(sampleBytes, colors > 256 ? 2 : 1);
    const pixelBytes = indexed ? indexBytes + (hasAlpha ? sampleBytes : 0) : (channels + metaChannelCount) * sampleBytes;
    const compression = fields.get("compression") ?? "None";
    if ((!indexed && fields.get("class") !== "DirectClass") || !["None", "LZMA", "Zip", "LZW", "BZip", "RLE"].includes(compression) || indexed && compression === "LZMA" || !(indexed ? [8, 16] : [8, 16, 32]).includes(depth) || !["sRGB", "RGB", "Gray", "CMYK"].includes(colorspace) && (fields.get("class") !== "DirectClass" || !["CIELab", "XYZ", "HSL", "YCbCr"].includes(colorspace))
        || compression === "LZMA" && (floating || ![8, 16].includes(depth) || !["sRGB", "RGB", "Gray"].includes(colorspace))
        || compression === "LZMA" && (floating || ![8, 16].includes(depth) || !["sRGB", "RGB", "Gray"].includes(colorspace))
        || floating && (indexed || ![16, 32].includes(depth))
        || indexed && (cmyk || !Number.isSafeInteger(colors) || colors < 1 || colors > 65536)
        || !Number.isSafeInteger(metaChannelCount) || metaChannelCount < 0 || metaChannelCount > 54 || indexed && metaChannelCount !== 0
        || !Number.isSafeInteger(width * height * (44 + metaChannelCount * 12))
        || !Number.isSafeInteger(declaredChannels) || declaredChannels < 0 || declaredChannels >= 64 || fields.has("quantum:format") && fields.get("quantum:format") !== "unsigned" && !floating
        || [...fields.keys()].some(key => key.startsWith("profile:"))) throw new Error("Unsupported MIFF encoding");
    let montage: ImageMetadata["montage"];
    const geometry = fields.get("montage");
    if (geometry !== undefined) {
        const directory: string[] = [], name: number[] = [];
        while (true) {
            const byte = (yield { offset: offset++, length: 1 })[0];
            if (byte === undefined) throw new Error("Truncated MIFF montage directory");
            if (byte === 0) {
                if (name.length) directory.push(new TextDecoder().decode(new Uint8Array(name)));
                break;
            }
            if (byte === 255) { directory.push(new TextDecoder().decode(new Uint8Array(name))); name.length = 0; }
            else name.push(byte);
        }
        montage = { geometry, directory };
    }
    const profiles: { icc?: Uint8Array; iptc?: Uint8Array; exif?: Uint8Array; xmp?: Uint8Array; photoshop?: Uint8Array } = {};
    for (const name of profileNames) {
        if (size - offset < 4) throw new Error("Truncated MIFF profile length");
        const prefix = yield { offset, length: 4 };
        if (prefix.length !== 4) throw new Error("Truncated MIFF profile length");
        const length = new DataView(prefix.buffer, prefix.byteOffset, 4).getUint32(0);
        offset += 4;
        if (length > size - offset) throw new Error("Truncated MIFF profile");
        if (name === "icc" || name === "iptc" || name === "exif" || name === "xmp" || name === "8bim") {
            let profile = new Uint8Array(length);
            for (let position = 0; position < length; position += 8192) {
                const count = Math.min(8192, length - position);
                const bytes = yield { offset: offset + position, length: count };
                if (bytes.length !== count) throw new Error("Truncated MIFF profile");
                profile.set(bytes, position);
            }
            // The shared EXIF representation starts at the TIFF header.
            if (name === "exif" && profile[0] === 69 && profile[1] === 120 && profile[2] === 105 && profile[3] === 102 && profile[4] === 0 && profile[5] === 0) profile = profile.subarray(6);
            profiles[name === "8bim" ? "photoshop" : name] = profile;
        }
        offset += length;
    }
    if (indexed && size - offset < colors * 3 * sampleBytes) throw new Error("Truncated MIFF palette");
    if (compression === "None" && size - offset < (indexed ? colors * 3 * sampleBytes : 0) + width * height * pixelBytes) throw new Error("Truncated MIFF raster");
    const renderingIntent = fields.get("rendering-intent");
    const gamma = Number(fields.get("gamma"));
    const orientation = ["topleft", "topright", "bottomright", "bottomleft", "lefttop", "righttop", "rightbottom", "leftbottom"].indexOf(fields.get("orientation")?.toLowerCase() ?? "") + 1;
    let virtualCanvas: ImageMetadata["virtualCanvas"];
    const page = fields.get("page");
    if (page !== undefined) {
        const [size, ...offsets] = resolveMagickPageGeometry(page).replaceAll("+", " +").replaceAll("-", " -").split(" ");
        const dimensions = size!.split("x").map(Number), [pageWidth, pageHeight] = dimensions;
        const [x = 0, y = 0] = offsets.map(Number);
        if (dimensions.length !== 2 || offsets.length > 2 || dimensions.some(value => !Number.isSafeInteger(value) || value < 0)
            || !Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new Error("Invalid MIFF page geometry");
        virtualCanvas = { width: pageWidth!, height: pageHeight!, x, y };
    }
    const disposal = Math.max(0, ["undefined", "none", "background", "previous"].indexOf(fields.get("dispose")?.toLowerCase() ?? "undefined"));
    const delay = Number(fields.get("delay") ?? 0), ticksPerSecond = Number(fields.get("ticks-per-second") ?? 100) || 100;
    if (!Number.isSafeInteger(delay) || delay < 0 || !Number.isSafeInteger(ticksPerSecond) || ticksPerSecond < 0) throw new Error("Invalid MIFF timing");
    const chromaticity: Partial<Record<keyof NonNullable<ImageMetadata["chromaticity"]>, readonly [number, number]>> = {};
    for (const key of ["red-primary", "green-primary", "blue-primary", "white-point"] as const) {
        const pair = fields.get(key)?.split(",");
        if (!pair || pair.length !== 2 || pair.some(value => !value.trim())) continue;
        const x = Number(pair[0]), y = Number(pair[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) chromaticity[key] = [x, y];
    }
    const [x = 0, y = x] = (fields.get("resolution") ?? "").split("x").map(Number);
    const unit = fields.get("units") === "PixelsPerInch" ? "inch" : fields.get("units") === "PixelsPerCentimeter" ? "cm" : "unknown";
    const resolution: ImageMetadata["resolution"] = Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0 ? { x, y, unit } : undefined;
    return { metadata: { ...profiles, ...(montage ? { montage } : {}), metaChannelCount, ...(renderingIntent ? { renderingIntent } : {}), ...(Object.keys(chromaticity).length ? { chromaticity } : {}), ...(Number.isFinite(gamma) ? { gamma } : {}), disposal, ...(orientation ? { orientation } : {}), ...(virtualCanvas ? { virtualCanvas } : {}), delay: [delay * 1000 / ticksPerSecond], ticksPerSecond, ...(Object.keys(properties).length ? { properties } : {}), format: "miff", width, height, channels, hasAlpha, depth: floating ? "float" : depth === 32 ? "uint" : depth === 16 ? "ushort" : "uchar", bitsPerSample: depth, space: cmyk ? "cmyk" : gray ? "b-w" : "srgb", magickColorspace: colorspace, density: resolution ? x * (unit === "cm" ? 2.54 : 1) : 72, ...(resolution ? { resolution } : fields.has("units") ? { magickUnits: unit } : {}), size, ...(indexed ? { isPalette: true } : {}) }, offset, colors: indexed ? colors : 0, pixelBytes, compression };
}

/** Traverse and validate every frame, yielding headers without retaining rasters. */
export function* miffFrames(size: number): Generator<MiffRead | Uint8Array | { start: number; header: MiffHeader }, void, Uint8Array> {
    let start = 0;
    while (start < size) {
        const steps = miffFrameHeader(size - start);
        let next = steps.next();
        while (!next.done) next = steps.next(yield { offset: start + next.value.offset, length: next.value.length });
        const { metadata, offset, colors, pixelBytes, compression } = next.value;
        const header = { ...next.value, metadata: { ...metadata, size }, offset: start + offset };
        yield { start, header };
        start += offset + colors * 3 * (metadata.depth === "ushort" ? 2 : 1);
        if (compression === "None") start += metadata.width * metadata.height * pixelBytes;
        else if (compression === "RLE") {
            let remaining = metadata.width * metadata.height;
            while (remaining) {
                if (size - start < pixelBytes + 1) throw new Error("Truncated MIFF raster");
                const repeat = (yield { offset: start + pixelBytes, length: 1 })[0];
                if (repeat === undefined) throw new Error("Truncated MIFF raster");
                remaining -= repeat + 1;
                if (remaining < 0) throw new Error("MIFF run exceeds raster");
                start += pixelBytes + 1;
            }
        } else start = yield* miffRaster(header);
    }
}

/** Scan adjacent frames without retaining their rasters. */
export function* miffHeader(size: number, page = 0, options?: SharpInputOptions): Generator<MiffRead | Uint8Array, MiffHeader, Uint8Array> {
    if (!Number.isSafeInteger(page) || page < 0) throw new RangeError("MIFF page out of range");
    const steps = miffFrames(size), delay: number[] = [];
    let selected: MiffHeader | undefined, next = steps.next(), pages = 0;
    try {
        while (!next.done) {
            if (!(next.value instanceof Uint8Array) && "header" in next.value) {
                const { header } = next.value;
                if (pages++ === page) {
                    checkLimitInputPixels(header.metadata.width, header.metadata.height, options);
                    selected = header;
                }
                delay.push(header.metadata.delay![0]!);
                next = steps.next();
            } else next = steps.next(yield next.value);
        }
    } finally { steps.return(); }
    if (!selected) throw new RangeError("MIFF page out of range");
    return { ...selected, metadata: { ...selected.metadata, delay, ...(pages > 1 ? { pages } : {}) } };
}

export function readMiffHeader(bytes: Uint8Array, page?: number, options?: SharpInputOptions) {
    const steps = miffHeader(bytes.length, page, options); let next = steps.next();
    try {
        while (!next.done) next = next.value instanceof Uint8Array ? steps.next() : steps.next(bytes.subarray(next.value.offset, next.value.offset + next.value.length));
        return next.value;
    } finally { steps.return(undefined!); }
}

export function miffPixels(bytes: Uint8Array, metadata: MiffHeader["metadata"], palette?: Uint8Array, metaChannel?: number) {
    const { channels, metaChannelCount } = metadata, hasAlpha = metaChannel === undefined && metadata.hasAlpha, sampleBytes = metadata.bitsPerSample! / 8;
    const colors = palette ? palette.length / (3 * sampleBytes) : 0, indexBytes = Math.max(sampleBytes, colors > 256 ? 2 : 1);
    const pixelBytes = palette ? indexBytes + (hasAlpha ? sampleBytes : 0) : (channels + metaChannelCount) * sampleBytes;
    const cmyk = metaChannel === undefined && metadata.space === "cmyk", lab = metaChannel === undefined && metadata.magickColorspace === "CIELab";
    const count = bytes.length / pixelBytes, data = new Uint8Array(count * 4), data16 = sampleBytes > 1 || cmyk || lab ? new Uint16Array(count * 4) : undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), gray = channels < 3;
    const hueSamples = cmyk || lab ? new Float64Array(count * 4) : undefined;
    // Keep Q16-HDRI quanta for interpolation; integer export planes are rounded separately.
    const evaluateSamples = metaChannel === undefined && metadata.depth === "float" && !hueSamples ? new Float64Array(count * 4) : undefined;
    const colormap = palette ? new DataView(palette.buffer, palette.byteOffset, palette.byteLength) : undefined;
    for (let pixel = 0; pixel < count; pixel++) {
        const index = colormap ? indexBytes === 2 ? view.getUint16(pixel * pixelBytes) : bytes[pixel * pixelBytes]! : 0;
        if (colormap && index >= colors) throw new Error("Invalid MIFF palette index");
        for (let channel = 0; channel < (cmyk ? channels : 4); channel++) {
            const source = colormap ? channel === 3 ? pixel * pixelBytes + indexBytes : (index * 3 + channel) * sampleBytes
                : (pixel * (channels + metaChannelCount) + (metaChannel !== undefined ? channels + metaChannel : cmyk ? channel : channel === 3 ? channels - 1 : gray ? 0 : channel)) * sampleBytes;
            const samples = channel < 3 && colormap ? colormap : view;
            let value: number;
            if (channel === 3 && !hasAlpha && !cmyk) value = 65535;
            else if (metadata.depth === "float") {
                if (sampleBytes === 4) value = samples.getFloat32(source);
                else {
                    const half = samples.getUint16(source), exponent = (half >>> 10) & 31, fraction = half & 1023;
                    value = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? fraction ? NaN : Infinity : (1 + fraction / 1024) * 2 ** (exponent - 15);
                    if (half & 0x8000) value = -value;
                }
                value = Number.isNaN(value) ? 0 : Math.max(0, Math.min(1, value)) * 65535;
            } else value = sampleBytes === 4 ? samples.getUint32(source) / 65537 : sampleBytes === 2 ? samples.getUint16(source) : samples.getUint8(source) * 257;
            if (hueSamples && channel < 4) {
                hueSamples[pixel * 4 + channel] = value / 65535;
            }
            if (!cmyk || channel === 4) {
                const target = pixel * 4 + (channel === 4 ? 3 : channel);
                if (evaluateSamples) evaluateSamples[target] = Math.fround(value) / 257;
                data[target] = Math.round(value / 257);
                if (data16) data16[target] = Math.round(value);
            }
        }
        if (cmyk) {
            for (let channel = 0; channel < 3; channel++) {
                // Q16-HDRI stores converted RGB as float quanta before integer export.
                const value = Math.fround((1 - hueSamples![pixel * 4 + channel]!) * (1 - hueSamples![pixel * 4 + 3]!) * 65535);
                data[pixel * 4 + channel] = Math.round(value / 257);
                data16![pixel * 4 + channel] = Math.round(value);
            }
            if (!hasAlpha) { data[pixel * 4 + 3] = 255; data16![pixel * 4 + 3] = 65535; }
        }
    }
    return { data, ...(evaluateSamples ? { evaluateSamples } : {}), ...(data16 ? { data16 } : {}), ...(hueSamples ? { hueSamples } : {}) };
}

// Read requests and decoded chunks share the same bounded decoder in both paths.
export function* miffRaster(header: ReturnType<typeof readMiffHeader>): Generator<{ offset: number; length: number } | Uint8Array, number, Uint8Array> {
    const { metadata, compression } = header, size = metadata.size!;
    let offset = header.offset + header.colors * 3 * (metadata.depth === "ushort" ? 2 : 1);
    if (compression === "BZip") return yield* miffBzipRaster({ ...header, offset });
    if (compression === "LZMA") return yield* miffLzma(offset, size, header.pixelBytes, metadata.width * metadata.height * header.pixelBytes);
    const stride = header.pixelBytes;
    const chunkBytes = Math.min(1024, Math.floor(8192 / stride)) * stride;
    let remaining = metadata.width * metadata.height * stride;
    function* read(length: number): Generator<{ offset: number; length: number }, Uint8Array, Uint8Array> {
        if (length > size - offset) throw new Error("Truncated MIFF raster");
        const bytes = yield { offset, length };
        if (bytes.length !== length) throw new Error("Truncated MIFF raster");
        offset += length;
        return bytes;
    }
    if (compression === "None") {
        while (remaining) {
            const bytes = yield* read(Math.min(chunkBytes, remaining));
            remaining -= bytes.length;
            yield bytes;
        }
        return offset;
    }
    if (compression === "RLE") {
        let run = 0;
        let sample = new Uint8Array(stride);
        while (remaining) {
            const chunk = new Uint8Array(Math.min(chunkBytes, remaining));
            for (let index = 0; index < chunk.length; index += stride) {
                if (run === 0) {
                    const packet = yield* read(stride + 1);
                    sample = packet.slice(0, stride);
                    run = packet[stride]! + 1;
                    if (run * stride > remaining) throw new Error("MIFF run exceeds raster");
                }
                chunk.set(sample, index);
                run--;
                remaining -= stride;
            }
            yield chunk;
        }
        return offset;
    }
    const codec = createByteCodec({ direction: "decode", format: "zlib", chunkSize: chunkBytes });
    let pending = new Uint8Array(chunkBytes), used = 0;
    try {
        while (remaining || !codec.complete && offset < size) {
            const header = yield* read(4);
            // Finished zlib trailers may occupy another packet; native row-flushed
            // streams instead end at EOF or the next MIFF signature.
            if (!remaining && header[0] === 105 && header[1] === 100 && header[2] === 61 && header[3] === 73) {
                offset -= 4;
                break;
            }
            let packet = new DataView(header.buffer, header.byteOffset, 4).getUint32(0);
            if (!packet || packet > size - offset) throw new Error("Invalid MIFF compressed packet");
            while (packet) {
                const input = yield* read(Math.min(packet, 8192));
                packet -= input.length;
                // Native MIFF flushes rows without a final zlib trailer.
                for (const bytes of codec.push(input)) {
                    if (bytes.length > remaining) throw new Error("Excess MIFF raster data");
                    remaining -= bytes.length;
                    for (let index = 0; index < bytes.length;) {
                        const take = Math.min(pending.length - used, bytes.length - index);
                        pending.set(bytes.subarray(index, index + take), used);
                        used += take;
                        index += take;
                        if (used === pending.length) {
                            yield pending;
                            pending = new Uint8Array(chunkBytes);
                            used = 0;
                        }
                    }
                }
                if (codec.consumed !== input.length) throw new Error("Invalid MIFF compressed packet");
            }
            if (codec.complete && remaining) throw new Error("Truncated MIFF raster");
        }
        if (used) yield pending.subarray(0, used);
    } finally { codec.close(); }
    return offset;
}

export function decodeMiffImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const header = readMiffHeader(bytes, options?.page, options), { metadata } = header;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const count = metadata.width * metadata.height, data = new Uint8Array(count * 4);
    const hueSamples = metadata.space === "cmyk" || metadata.magickColorspace === "CIELab" ? new Float64Array(count * 4) : undefined;
    const evaluateSamples = metadata.depth === "float" && !hueSamples ? new Float64Array(count * 4) : undefined;
    const data16 = metadata.bitsPerSample! > 8 || hueSamples ? new Uint16Array(count * 4) : undefined;
    const metaChannels: RgbaImage[] = Array.from({ length: metadata.metaChannelCount }, () => ({
        ...metadata, metaChannelCount: 0, channels: 1, space: "b-w", magickColorspace: "Gray", hasAlpha: false,
        data: new Uint8Array(count * 4), ...(metadata.bitsPerSample! > 8 ? { data16: new Uint16Array(count * 4) } : {})
    }));
    const palette = header.colors ? bytes.subarray(header.offset, header.offset + header.colors * 3 * (metadata.depth === "ushort" ? 2 : 1)) : undefined;
    const steps = miffRaster(header);
    let next = steps.next(), position = 0;
    try {
        while (!next.done) {
            if (next.value instanceof Uint8Array) {
                const pixels = miffPixels(next.value, metadata, palette);
                data.set(pixels.data, position); data16?.set(pixels.data16!, position); hueSamples?.set(pixels.hueSamples!, position); evaluateSamples?.set(pixels.evaluateSamples!, position);
                for (const [index, plane] of metaChannels.entries()) {
                    const samples = miffPixels(next.value, metadata, undefined, index);
                    plane.data.set(samples.data, position);
                    plane.data16?.set(samples.data16!, position);
                }
                position += pixels.data.length;
                next = steps.next();
            } else next = steps.next(bytes.subarray(next.value.offset, next.value.offset + next.value.length));
        }
    } finally { steps.return(header.offset); }
    return { ...metadata, data, ...(evaluateSamples ? { evaluateSamples } : {}), ...(metaChannels.length ? { metaChannels } : {}), ...(data16 ? { data16 } : {}), ...(hueSamples ? { hueSamples } : {}) };
}
