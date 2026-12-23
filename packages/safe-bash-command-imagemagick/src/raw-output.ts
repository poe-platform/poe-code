import { InlineBase64, inlineHeader } from "./inline-output.js";
import { encodeJbigImageSteps, encodeJbigFromStorage } from "./jbig-output.js";
import { encodeCipImageSteps, encodeCipFromStorage } from "./cip-output.js";
import { encodeMatImageSteps, encodeMatFromStorage } from "./mat-output.js";
import { encodeRgfImageSteps, encodeRgfFromStorage } from "./rgf-output.js";
import { encodePictImageSteps, encodePictFromStorage } from "./pict-output.js";
import { encodeSf3ImageSteps, encodeSf3FromStorage } from "./sf3-output.js";
import { encodeAvsImageSteps, encodeAvsFromStorage } from "./avs-output.js";
import { encodeBayerImageSteps, encodeBayerFromStorage } from "./bayer-output.js";
import { encodePcdImageSteps, encodePcdFromStorage } from "./pcd-output.js";
import { encodeDpxImageSteps, encodeDpxFromStorage } from "./dpx-output.js";
import { mpcHeader, mpcPixels, mpcStoredPixels } from "./mpc.js";
import { encodeImage as encodeRaster, encodeStoredImage as encodeStoredRaster, type ImageFormat as RasterFormat, type OutputEncodeOptions as RasterOptions, type RgbaImage, type StoredRgbaImage, type ImageByteStorage, type OutputInfo } from "@poe-code/image-ast/portable";
import { yieldTurn } from "safe-bash-contracts/yield";
import { encodeMapImage, encodeMapFromStorage } from "./map-output.js";
import { encodePalImage, encodePalFromStorage } from "./pal-output.js";
import { encodeMonoImage, encodeMonoFromStorage } from "./mono-output.js";
import { encodeIsobrlImage, encodeIsobrlFromStorage } from "./isobrl-output.js";
import { rgbToCmyk } from "./colorspace-cmyk.js";
import type { HueMetadata } from "./colorspace-hue.js";
import { encodeYuvImage, encodeYuvFromStorage } from "./yuv-output.js";
import { encodeSvgImage, encodeSvgFromStorage } from "./svg-output.js";
import { encodeSgiImageSteps, encodeSgiFromStorage } from "./sgi-output.js";
import { encodeBrfImage, encodeBrfFromStorage } from "./brf-output.js";
import { encodeDdsImageSteps, encodeDdsFromStorage } from "./dds-output.js";
import { encodeDcxImage, encodeDcxFromStorage } from "./dcx-output.js";
import { magickInput, type MagickFormatContext } from "./stored-stack.js";

export type RawImage = RgbaImage & { [magickInput]?: MagickFormatContext; rawFrames?: readonly RgbaImage[] };
export type StoredRawImage = StoredRgbaImage & { [magickInput]?: MagickFormatContext; rawFrames?: { length: number; at(index: number): Promise<StoredRgbaImage> } };

export type RawCoder = "rgb" | "rgba" | "rgbo" | "bgr" | "bgra" | "bgro" | "gray" | "graya" | "cmyk" | "cmyka" | "ycbcr" | "ycbcra";
export type ImageFormat = "jbig" | "strimg" | "sf3" | "bayer" | "cip" | "mat" | "rgf" | "pict" | "avs" | "aai" | "pcd" | "dpx" | "pgx" | "vicar" | "sgi" | "isobrl" | "isobrl6" | RasterFormat | RawCoder | "map" | "farbfeld" | "mono" | "pal" | "mpc" | "h" | "yuv" | "brf" | "dds" | "dcx";
export type OutputEncodeOptions = Omit<RasterOptions, "format"> & { format: ImageFormat; inline?: boolean | undefined; sgiRle?: boolean; inputType?: string | undefined; rawInterlace?: "line" | "plane" | "partition" | undefined; rawDefines?: Readonly<Record<string, string>> | undefined; jpegExtent?: number | undefined; webpTargetSize?: number | undefined; webpPass?: number | undefined };

export function pngSourceOptions(image: Pick<RgbaImage, "properties">, options: OutputEncodeOptions): OutputEncodeOptions {
    // PNG00 uses the source coder's storage layout, independently of pixel depth
    // and automatic PNG optimization. Explicit indexed output also omits tRNS.
    const color = Number(image.properties?.["png:IHDR.color-type-orig"]);
    const depth = Number(image.properties?.["png:IHDR.bit-depth-orig"]);
    return { ...options,
        ...(options.pngColorType === undefined && (color === 0 || color === 2 || color === 3 || color === 4 || color === 6) ? { pngColorType: color } : {}),
        ...(options.pngBitDepth === undefined && (depth === 1 || depth === 2 || depth === 4 || depth === 8 || depth === 16) ? { pngBitDepth: depth } : {}) };
}

export function heifOutputOptions(defines: OutputEncodeOptions["rawDefines"]): Pick<RasterOptions, "chromaSubsampling" | "heifSpeed" | "chromaDownsampling"> {
    const chroma = defines?.["heic:chroma"], speed = defines?.["heic:speed"];
    if (chroma !== undefined && chroma !== "420" && chroma !== "444") throw new Error("heic:chroma must be 420 or 444");
    const downsampling = defines?.["heic:chroma-downsampling"]?.toLowerCase();
    return { chromaSubsampling: chroma === "444" ? "4:4:4" : "4:2:0",
        ...(speed === undefined ? {} : { heifSpeed: Number.parseInt(speed, 10) }),
        ...(downsampling === "nearest-neighbor" || downsampling === "average" ? { chromaDownsampling: downsampling } : {}) };
}

export function heifOutputProperties(image: Pick<RgbaImage, "properties" | "icc">, defines: OutputEncodeOptions["rawDefines"]): Record<string, string> {
    const properties = { ...image.properties };
    for (const name of ["cicp", "clli"]) {
        const key = `heic:${name}`, explicit = defines?.[key];
        if (explicit !== undefined) properties[key] = explicit;
        else if ((name === "cicp" && image.icc) || ["false", "0", "no", "off"].includes(defines?.[`heic:preserve-${name}`]?.toLowerCase() ?? "")) delete properties[key];
    }
    return properties;
}

/** Search complete output sizes, including alpha and container overhead. */
function* webpTargetQualities(options: OutputEncodeOptions): Generator<number, number, number> {
    let low = 0, high = 100, quality = Math.round(options.quality ?? 80);
    let best = quality, distance = Infinity;
    for (let pass = 0; pass < (options.webpPass ?? 6) && low <= high; pass++) {
        const size = yield quality;
        const error = Math.abs(size - options.webpTargetSize!);
        if (error < distance) { best = quality; distance = error; }
        if (error === 0) break;
        if (size < options.webpTargetSize!) low = quality + 1;
        else high = quality - 1;
        // Check the reachable endpoint before spending passes bisecting the range.
        quality = pass === 0 ? (size < options.webpTargetSize! ? 100 : 0) : Math.floor((low + high) / 2);
    }
    return best;
}
export function isRawCoder(format: string | undefined): format is RawCoder {
    return format === "rgbo" || format === "bgro" || format === "rgb" || format === "rgba" || format === "bgr" || format === "bgra" || format === "gray" || format === "graya" || format === "cmyk" || format === "cmyka" || format === "ycbcr" || format === "ycbcra";
}

/** VICAR exports one BYTE grayscale plane after a fixed-size text label. */
function vicarHeader(image: Pick<RgbaImage, "width" | "height">): Uint8Array {
    const label = `LBLSIZE=4096 FORMAT='BYTE' TYPE='IMAGE' BUFSIZE=20000 DIM=2 EOL=0 RECSIZE=${image.width} ORG='BSQ' NL=${image.height} NS=${image.width} NB=1 N1=0 N2=0 N3=0 N4=0 NBB=0 NLB=0 TASK='ImageMagick'`;
    return new TextEncoder().encode((label + "\0").padEnd(4096, " "));
}

function farbfeldHeader(image: Pick<RgbaImage, "width" | "height">): Uint8Array {
    const header = new Uint8Array(16);
    header.set(new TextEncoder().encode("farbfeld"));
    const view = new DataView(header.buffer);
    view.setUint32(8, image.width);
    view.setUint32(12, image.height);
    return header;
}

function* cHeaderBytes(bytes: Uint8Array): Generator<Uint8Array> {
    for (let offset = 0; offset < bytes.length; offset += 1024) {
        yield new TextEncoder().encode(Array.from(bytes.subarray(offset, offset + 1024), byte => `0x${byte.toString(16).padStart(2, "0")},`).join(" ") + "\n");
    }
}

// PGX uses unsigned, whole-byte gray samples; alpha and raw interlace do not apply.
function pgxEncoding(image: Pick<RgbaImage, "width" | "height" | "bitsPerSample" | "depth">, options: OutputEncodeOptions) {
    const requested = options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
    const depth = requested <= 8 ? 8 : requested <= 16 ? 16 : 32;
    const endian = options.endian ?? "msb";
    const header = new TextEncoder().encode(`PG ${endian === "lsb" ? "LM" : "ML"} + ${depth} ${image.width} ${image.height}\n`);
    return { header, encoding: { format: "gray", netpbmDepth: depth, endian } as const };
}

/** AAI stores BGRA bytes and reserves 255; opaque alpha is written as 254. */
function aaiHeader(image: Pick<RgbaImage, "width" | "height">): Uint8Array {
    const header = new Uint8Array(8), view = new DataView(header.buffer);
    view.setUint32(0, image.width, true);
    view.setUint32(4, image.height, true);
    return header;
}

function* encodeAaiImageSteps(image: RawImage): Generator<void, Uint8Array> {
    const frames = image.rawFrames ?? [image];
    const data = new Uint8Array(frames.reduce((size, frame) => size + 8 + frame.width * frame.height * 4, 0));
    let offset = 0;
    for (const frame of frames) {
        yield;
        data.set(aaiHeader(frame), offset); offset += 8;
        for (let start = 0; start < frame.width * frame.height * 4; start += 16384) {
            yield;
            const end = Math.min(start + 16384, frame.width * frame.height * 4);
            const chunk = encodeRawPixels({ ...frame, width: (end - start) / 4, height: 1, data: frame.data.subarray(start, end), ...(frame.data16 ? { data16: frame.data16.subarray(start, end) } : {}) }, { format: "bgra", netpbmDepth: 8 }, [0, 1, 2, 3]);
            for (let i = 3; i < chunk.length; i += 4) if (chunk[i] === 255) chunk[i] = 254;
            data.set(chunk, offset); offset += chunk.length;
        }
    }
    return data;
}

export function* encodeImageSteps(image: RawImage, options: OutputEncodeOptions): Generator<void, ReturnType<typeof encodeRaster>, void> {
    if (options.inline) {
        const header = inlineHeader(options.format);
        const encoded = yield* encodeImageSteps(image, { ...options, inline: false });
        const data = new Uint8Array(header.length + 4 * Math.ceil(encoded.data.length / 3));
        data.set(header);
        const base64 = new InlineBase64();
        let offset = header.length;
        for (const chunk of base64.write(encoded.data)) { yield; data.set(chunk, offset); offset += chunk.length; }
        data.set(base64.finish(), offset);
        return { ...encoded, data };
    }
    if (options.format === "sf3") return { data: yield* encodeSf3ImageSteps(image, options.netpbmDepth), format: "raw", channels: 3 };
    if (options.format === "bayer") return { data: yield* encodeBayerImageSteps(image, options), format: "raw", channels: 1 };
    if (options.format === "dds") return { data: yield* encodeDdsImageSteps(image, options), format: "raw", channels: image.hasAlpha ? 4 : 3 };
    if (options.format === "cip") return { data: yield* encodeCipImageSteps(image, options), format: "raw", channels: 1 };
    if (options.format === "jbig") return { data: yield* encodeJbigImageSteps(image), format: "raw", channels: 1 };
    if (options.format === "rgf") return { data: yield* encodeRgfImageSteps(image), format: "raw", channels: 1 };
    if (options.format === "mat") return { data: yield* encodeMatImageSteps(image), format: "raw", channels: 3 };
    if (options.format === "pict") return { data: yield* encodePictImageSteps(image), format: "raw", channels: 4 };
    if (options.format === "avs") return { data: yield* encodeAvsImageSteps(image), format: "raw", channels: 4 };
    if (options.format === "aai") return { data: yield* encodeAaiImageSteps(image), format: "raw", channels: 4 };
    if (options.format === "pcd") return { data: yield* encodePcdImageSteps(image), format: "raw", channels: 3 };
    if (options.format === "dpx") return { data: yield* encodeDpxImageSteps(image, options), format: "raw", channels: image.hasAlpha ? 4 : 3 };
    if (options.format === "sgi") {
        const data = yield* encodeSgiImageSteps(image, options.netpbmDepth, options.sgiRle);
        return { data, format: "raw", channels: data[11]! };
    }
    return encodeImage(image, options);
}

export function encodeImage(image: RawImage, options: OutputEncodeOptions): ReturnType<typeof encodeRaster> {
    // STRIMG always writes headerless, row-major 8-bit grayscale samples.
    if (options.format === "strimg") options = { format: "gray", netpbmDepth: 8 };
    if (options.format === "pnm" && image.netpbmPages?.length) {
        const frames = image.netpbmPages.map(page => encodeImage({ ...page, netpbmPages: undefined }, options));
        const data = new Uint8Array(frames.reduce((size, frame) => size + frame.data.length, 0));
        let offset = 0;
        for (const frame of frames) { data.set(frame.data, offset); offset += frame.data.length; }
        return { ...frames[0]!, data };
    }
    // Explicit TrueColor bypasses PNM classification; its pixmap output is always binary.
    if (options.format === "pnm" && options.inputType === "truecolor") options = { ...options, format: "ppm", netpbmAscii: false };
    if (options.format === "pnm" && image[magickInput]?.imageType?.startsWith("Grayscale")) options = { ...options, format: "pgm" };
    if (options.format === "svg") return { data: encodeSvgImage(image), format: "svg", channels: image.hasAlpha ? 4 : 3 };
    if (["heic", "heif", "avif"].includes(options.format)) {
        image = { ...image, properties: heifOutputProperties(image, options.rawDefines) };
        options = { ...options, ...heifOutputOptions(options.rawDefines) };
    }
    if (options.format === "heic" || options.format === "heif")
        options = { ...options, lossless: (options.quality ?? 0) >= 100 };
    if (options.format === "jpeg" && image.quality) options = { ...options, quality: image.quality, chromaSubsampling: image.quality < 90 ? "4:2:0" : "4:4:4" };
    if (options.format === "png" && (image.resolution?.x === 0 || image.resolution?.y === 0)) options = { ...options, omitPngResolution: true };
    if (options.format === "png" && options.pngCoder === "png00") options = pngSourceOptions(image, options);
    if (options.format === "pam") options = { ...options, netpbmDepth: options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8) };
    if (options.format === "h") {
        const encoded = encodeRaster(image, { ...options, format: "pnm" });
        const chunks = [new TextEncoder().encode("static const unsigned char MagickImage[] = {\n"), ...cHeaderBytes(encoded.data), new TextEncoder().encode("};\n")];
        const data = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
        return { ...encoded, data };
    }
    if (options.format === "mpc") {
        if (options.outputFilename === "-") throw new Error("MPC output requires a filename for its pixel cache");
        const header = mpcHeader(image), pixels = mpcPixels(image), data = new Uint8Array(header.length + pixels.length);
        data.set(header); data.set(pixels, header.length);
        return { data, format: "raw", channels: image.hasAlpha ? 4 : 3 };
    }
    if (options.format === "vicar") {
        const data = new Uint8Array(4096 + image.width * image.height);
        data.set(vicarHeader(image));
        data.set(encodeRawPixels(image, { format: "gray", netpbmDepth: 8 }, [0]), 4096);
        return { data, format: "raw", channels: 1 };
    }
    if (options.format === "farbfeld") {
        const data = new Uint8Array(16 + image.width * image.height * 8);
        data.set(farbfeldHeader(image));
        data.set(encodeRawPixels(image, { format: "farbfeld", netpbmDepth: 16, endian: "msb" }, [0, 1, 2, 3]), 16);
        return { data, format: "raw", channels: 4 };
    }
    if (options.format === "mat") {
        const steps = encodeMatImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 3 };
    }
    if (options.format === "cip") {
        const steps = encodeCipImageSteps(image, options);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 1 };
    }
    const format = options.format;
    if (format === "sf3") {
        const steps = encodeSf3ImageSteps(image, options.netpbmDepth);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 3 };
    }
    if (format === "bayer") {
        const steps = encodeBayerImageSteps(image, options);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 1 };
    }
    if (format === "jbig") {
        const steps = encodeJbigImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 1 };
    }
    if (format === "rgf") {
        const steps = encodeRgfImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 1 };
    }
    if (format === "pict") {
        const steps = encodePictImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 4 };
    }
    if (format === "avs") {
        const steps = encodeAvsImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 4 };
    }
    if (format === "aai") {
        const steps = encodeAaiImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 4 };
    }
    if (format === "pcd") {
        const steps = encodePcdImageSteps(image);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: 3 };
    }
    if (format === "dpx") {
        const steps = encodeDpxImageSteps(image, options);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: image.hasAlpha ? 4 : 3 };
    }
    if (format === "pgx") {
        const { header, encoding } = pgxEncoding(image, options);
        const pixels = encodeRawPixels(image, encoding, [0]);
        const data = new Uint8Array(header.length + pixels.length);
        data.set(header); data.set(pixels, header.length);
        return { data, format: "raw", channels: 1 };
    }
    if (format === "sgi") {
        const steps = encodeSgiImageSteps(image, options.netpbmDepth, options.sgiRle);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: next.value[11]! };
    }
    if (format === "dcx") return { data: encodeDcxImage(image, { ...options, format: "pcx" }), format: "raw", channels: 3 };
    if (format === "dds") {
        const steps = encodeDdsImageSteps(image, options);
        let next = steps.next();
        while (!next.done) next = steps.next();
        return { data: next.value, format: "raw", channels: image.hasAlpha ? 4 : 3 };
    }
    if (format === "brf") return { data: encodeBrfImage(image), format: "raw", channels: 1 };
    if (format === "isobrl" || format === "isobrl6") return { data: encodeIsobrlImage(image, format === "isobrl6" ? 3 : 4), format: "raw", channels: 1 };
    if (format === "yuv") return { data: encodeYuvImage(image, options), format: "raw", channels: 3 };
    if (format === "pal") return { data: encodePalImage(image), format: "raw", channels: 3 };
    if (format === "mono") return { data: encodeMonoImage(image, options.endian), format: "raw", channels: 1 };
    if (format === "map") return { data: encodeMapImage(image), format: "raw", channels: 3 };
    if (format !== "strimg" && !isRawCoder(format)) {
        if (format === "webp" && options.lossless === false && (options.webpTargetSize ?? 0) > 0) {
            const search = webpTargetQualities(options);
            let next = search.next();
            while (!next.done) {
                const quality = next.value;
                const encoded = encodeRaster(image, { ...options, format, quality, synthesizeExif: false });
                next = search.next(encoded.data.length);
                if (next.done && next.value === quality) return encoded;
            }
            return encodeRaster(image, { ...options, format, quality: next.value, synthesizeExif: false });
        }
        let encoded = encodeRaster(image, { ...options, format, synthesizeExif: false });
        if (format === "jpeg" && options.jpegExtent !== undefined && encoded.data.length > options.jpegExtent) {
            let low = 1, high = Math.floor(options.quality ?? 92) - 1;
            let best: typeof encoded | undefined;
            while (low <= high) {
                const quality = Math.floor((low + high) / 2);
                encoded = encodeRaster(image, { ...options, format, quality, chromaSubsampling: quality < 90 ? "4:2:0" : "4:4:4", synthesizeExif: false });
                if (encoded.data.length <= options.jpegExtent) { best = encoded; low = quality + 1; }
                else high = quality - 1;
            }
            return best ?? encoded;
        }
        return encoded;
    }
    // Native RGBO adds zero opacity only to packed and Line output; BGRO has three channels.
    const channels = (format.startsWith("gray") ? 1 : format.startsWith("cmyk") ? 4 : 3) + (format.endsWith("a") || (format === "rgbo" && options.rawInterlace !== "plane" && options.rawInterlace !== "partition") ? 1 : 0);
    const selectedChannels = Array.from({ length: channels }, (_, channel) => channel);
    if (!image.rawFrames) return { data: encodeRawPixels(image, options, selectedChannels), format: "raw", channels };
    const frames = options.rawInterlace === "partition"
        ? selectedChannels.flatMap(channel => image.rawFrames!.map(frame => encodeRawPixels(frame, options, [channel])))
        : image.rawFrames.map(frame => encodeRawPixels(frame, options, selectedChannels));
    const data = new Uint8Array(frames.reduce((size, frame) => size + frame.length, 0));
    let offset = 0;
    for (const frame of frames) { data.set(frame, offset); offset += frame.length; }
    return { data, format: "raw", channels };
}

function encodeRawPixels(image: RgbaImage & HueMetadata, options: OutputEncodeOptions, channels: readonly number[]): Uint8Array {
    const format = options.format;
    const requestedDepth = options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
    const depth = options.tiffFloatDepth ?? (requestedDepth === 32 || requestedDepth === 64 || requestedDepth === 1 || requestedDepth === 2 || requestedDepth === 4 || requestedDepth >= 8 && requestedDepth <= 16 ? requestedDepth : requestedDepth > 8 ? 16 : 8);
    const cmykToRgb = depth < 16 && image.space === "cmyk" && (format === "rgb" || format === "rgba" || format === "rgbo");
    const defines = options.rawDefines;
    let minimum = Number.parseFloat(defines?.["quantum:minimum"] ?? "0") || 0;
    const maximumFloat = Number.parseFloat(defines?.["quantum:maximum"] ?? "1") || 0;
    let quantumScale = minimum === maximumFloat ? minimum === 0 ? 0 : 65535 / minimum : 65535 / (maximumFloat - minimum);
    if (minimum === maximumFloat) minimum = 0;
    if (defines?.["quantum:scale"] !== undefined) quantumScale = Number.parseFloat(defines["quantum:scale"]) || 0;
    const inverseScale = Math.abs(quantumScale) >= 1e-12 ? 1 / quantumScale : 1;
    const pixels = image.width * image.height;
    const rowSamples = image.width * (options.rawInterlace ? 1 : channels.length);
    const rowBytes = Math.ceil(rowSamples * depth / 8);
    const data = new Uint8Array(rowBytes * image.height * (options.rawInterlace ? channels.length : 1));
    // Floating exports use fractional Q16-HDRI samples without an integer rounding step.
    const working = options.tiffFloatDepth || format === "farbfeld" || format === "gray" && (depth === 10 || depth === 12) ? image.evaluateSamples : undefined;
    const view = new DataView(data.buffer), samples = working ?? image.data16 ?? image.data;
    const scale = !working && image.data16 ? 65535 : 255, maximum = 2 ** depth - 1;
    // Native packed BGR/BGRO use RGB order below 16 bits, except at 8 bits;
    // packed BGRA does so at 10 bits. All three use RGB for 32/64-bit floats.
    // Plane output always uses RGB order.
    const reverseChannels = format.startsWith("bgr") && options.rawInterlace !== "plane"
        && !(!options.rawInterlace && (depth === 10 || depth < 16 && depth !== 8 && (format === "bgr" || format === "bgro")
            || options.tiffFloatDepth === 32 || options.tiffFloatDepth === 64));
    const linearCmyk = format.startsWith("cmyk") && image.space !== "cmyk" && (image.magickColorspace === "RGB" || image.magickColorspace === "scRGB"
        || (image.space === "b-w" || image.space === "grey16") && image.gamma === 1 && image.magickColorspace !== "Gray");
    for (let pixel = 0; pixel < pixels; pixel++) {
        let inks = format.startsWith("cmyk") && !linearCmyk ? image.space === "cmyk" && image.hueSamples
            ? image.hueSamples.subarray(pixel * 4, pixel * 4 + 4)
            : image.evaluateSamples
            ? rgbToCmyk(image.evaluateSamples[pixel * 4]! / 255, image.evaluateSamples[pixel * 4 + 1]! / 255, image.evaluateSamples[pixel * 4 + 2]! / 255)
            : rgbToCmyk(samples[pixel * 4]! / scale, samples[pixel * 4 + 1]! / scale, samples[pixel * 4 + 2]! / scale) : undefined;
        if (linearCmyk) {
            const rgb = [0, 1, 2].map(channel => {
                // The raw coder quantizes 8-bit linear channels before converting to nonlinear RGB.
                const value = depth <= 8 ? image.data[pixel * 4 + channel]! / 255
                    : image.evaluateSamples ? image.evaluateSamples[pixel * 4 + channel]! / 255 : samples[pixel * 4 + channel]! / scale;
                return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
            });
            inks = rgbToCmyk(rgb[0]!, rgb[1]!, rgb[2]!);
        }
        for (let c = 0; c < channels.length; c++) {
            const channel = channels[c]!;
            const index = format === "graya" && channel === 1 ? 3 : reverseChannels && channel < 3 ? 2 - channel : channel;
            // Below 16 bits, the RGB coder clamps inks first; otherwise use the converted RGB backing.
            const value = cmykToRgb && image.hueSamples && index < 3
                ? Math.fround((1 - Math.max(0, Math.min(1, image.hueSamples[pixel * 4 + index]!)))
                    * (1 - Math.max(0, Math.min(1, image.hueSamples[pixel * 4 + 3]!))) * 65535) * scale / 65535
                : format.startsWith("ycbcr") && image.hueSamples
                ? index === 3 && !image.hasAlpha ? scale : Math.max(0, Math.min(1, image.hueSamples[pixel * 4 + index]!)) * scale
                : format === "farbfeld" && index < 3 && image.hueSamples
                ? Math.max(0, Math.min(1, image.hueSamples[pixel * 4 + index]!)) * scale
                : inks
                ? channel < 4 ? Math.max(0, Math.min(1, inks[channel]!)) * scale : image.hasAlpha ? samples[pixel * 4 + 3]! : scale
                : format.startsWith("gray") && channel === 0
                // Gray images already carry their sample in red, including masked alpha extraction.
                ? image.channels <= 2 ? samples[pixel * 4]!
                    : 0.212656 * samples[pixel * 4]! + 0.715158 * samples[pixel * 4 + 1]! + 0.072186 * samples[pixel * 4 + 2]!
                : format === "rgbo" && channel === 3 ? 0 : index === 3 && !image.hasAlpha ? scale : samples[pixel * 4 + index]!;
            // The 4-bit GRAY and GRAYA exporters take the high nibble of the rounded 8-bit luma.
            let quantum = format === "farbfeld" ? Math.round(Math.max(0, Math.min(1, value / scale)) * 65535)
                : format.startsWith("gray") && channel === 0 && depth === 4
                ? Math.round(value * 255 / scale) >> 4
                // Q16-HDRI converts grayscale luma to a float quantum before widening it.
                : format.startsWith("gray") && channel === 0 && depth > 16
                ? Math.round(Math.fround(value * 65535 / scale) * maximum / 65535)
                : Math.round(value * maximum / scale);
            if (format === "graya" && !options.rawInterlace) {
                // Native packed GRAYA reverses bilevel gray and wraps 4-bit alpha at 16.
                if (depth === 1 && channel === 0) quantum = value > scale / 2 ? 0 : 1;
                if (depth === 4 && channel === 1) quantum = Math.round(value * 16 / scale) & 15;
            }
            if (depth === 1 && format.startsWith("gray") && channel === 0
                && defines?.["quantum:polarity"]?.toLowerCase() === "min-is-white") quantum = 1 - quantum;
            const sample = (options.rawInterlace === "plane" || options.rawInterlace === "partition") ? c * pixels + pixel
                : options.rawInterlace === "line" ? Math.floor(pixel / image.width) * image.width * channels.length + c * image.width + pixel % image.width
                : pixel * channels.length + c;
            const rowBit = (sample % rowSamples) * depth;
            const offset = Math.floor(sample / rowSamples) * rowBytes + Math.floor(rowBit / 8);
            const little = options.endian === undefined || options.endian === "lsb";
            if (options.tiffFloatDepth) {
                // ImageMagick scales Q16 samples by the reciprocal quantum range.
                const sampleQuantum = value * (65535 / scale);
                // Computed gray and rescaled inks pass through Q16-HDRI float storage before export.
                const normalized = (format.startsWith("gray") && channel === 0 || inks && channel < 4 ? Math.fround(sampleQuantum) : sampleQuantum) * (depth === 16 ? 1 / 65535 : inverseScale) + (depth === 16 ? 0 : minimum);
                if (depth === 64) view.setFloat64(offset, normalized, little);
                else if (depth === 32) view.setFloat32(offset, normalized, little);
                else {
                    const exponent = Math.floor(Math.log2(normalized));
                    const half = normalized < 2 ** -14 ? Math.round(normalized * 2 ** 24)
                        : (exponent + 15) * 1024 + Math.round((normalized / 2 ** exponent - 1) * 1024);
                    view.setUint16(offset, half, little);
                }
            } else if (depth < 8) data[offset] = data[offset]! | (quantum << (8 - depth - rowBit % 8));
            else if (depth > 8 && depth < 16) {
                // Packed raw samples are MSB-first; zero padding ends each row.
                const packed = quantum << (24 - depth - rowBit % 8);
                data[offset] = data[offset]! | (packed >>> 16);
                data[offset + 1] = data[offset + 1]! | ((packed >>> 8) & 255);
                if (depth + rowBit % 8 > 16) data[offset + 2] = data[offset + 2]! | (packed & 255);
            }
            else if (depth === 16) view.setUint16(offset, quantum, little);
            else if (depth === 32) view.setUint32(offset, quantum, little);
            // Native unsigned 64-bit samples use MSB-first packing, including for LSB endian.
            else if (depth === 64) view.setBigUint64(offset, quantum >= 2 ** 64 ? 0xffffffffffffffffn : BigInt(quantum));
            else data[offset] = quantum;
        }
    }
    if (format === "graya" && depth === 1 && !options.rawInterlace && image.width % 4 === 3) {
        // Match ImageMagick's ExportGrayAlphaQuantum: a three-pixel tail exports only two pairs.
        // Keep this compatibility quirk in the command coder, outside shared image encoders.
        for (let offset = rowBytes - 1; offset < data.length; offset += rowBytes) data[offset] = data[offset]! & 0xf0;
    }
    return data;
}

export async function* encodeStoredImage(image: StoredRawImage, storage: ImageByteStorage, signal: AbortSignal, options: OutputEncodeOptions): ReturnType<typeof encodeStoredRaster> {
    if (options.inline) {
        const header = inlineHeader(options.format), base64 = new InlineBase64();
        let size = header.length;
        yield header;
        for await (const bytes of encodeStoredImage(image, storage, signal, { ...options, inline: false })) {
            for (const chunk of base64.write(bytes)) { await yieldTurn(signal); size += chunk.length; yield chunk; }
        }
        await yieldTurn(signal);
        const tail = base64.finish();
        yield tail;
        return { format: "raw", width: image.width, height: image.height, channels: image.channels, premultiplied: false, size: size + tail.length };
    }
    // STRIMG always writes headerless, row-major 8-bit grayscale samples.
    if (options.format === "strimg") options = { format: "gray", netpbmDepth: 8 };
    if (options.format === "pnm" && image.storedNetpbmPages?.length) {
        let info: OutputInfo | undefined, size = 0;
        for (let index = 0; index < image.storedNetpbmPages.length; index++) {
            signal.throwIfAborted();
            const page = await image.storedNetpbmPages.at(index);
            const output = encodeStoredImage({ ...page, storedNetpbmPages: undefined }, storage, signal, options);
            let next = await output.next();
            while (!next.done) { size += next.value.length; yield next.value; next = await output.next(); }
            info ??= next.value;
        }
        return info ? { ...info, size } : undefined;
    }
    if (options.format === "pnm" && options.inputType === "truecolor") options = { ...options, format: "ppm", netpbmAscii: false };
    if (options.format === "pnm" && image[magickInput]?.imageType?.startsWith("Grayscale")) options = { ...options, format: "pgm" };
    if (["heic", "heif", "avif"].includes(options.format)) {
        image = { ...image, properties: heifOutputProperties(image, options.rawDefines) };
        options = { ...options, ...heifOutputOptions(options.rawDefines) };
    }
    if (options.format === "heic" || options.format === "heif")
        options = { ...options, lossless: (options.quality ?? 0) >= 100 };
    if (options.format === "jpeg" && image.quality) options = { ...options, quality: image.quality, chromaSubsampling: image.quality < 90 ? "4:2:0" : "4:4:4" };
    if (options.format === "png" && (image.resolution?.x === 0 || image.resolution?.y === 0)) options = { ...options, omitPngResolution: true };
    if (options.format === "png" && options.pngCoder === "png00") options = pngSourceOptions(image, options);
    if (options.format === "pam") options = { ...options, netpbmDepth: options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8) };
    if (options.format === "farbfeld") {
        yield farbfeldHeader(image);
        options = { format: "farbfeld", netpbmDepth: 16, endian: "msb" };
    }
    if (options.format === "mat") {
        let size = 0;
        for await (const chunk of encodeMatFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 3, premultiplied: false, size };
    }
    if (options.format === "svg") {
        let size = 0;
        for await (const chunk of encodeSvgFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "svg", width: image.width, height: image.height, channels: image.hasAlpha ? 4 : 3, premultiplied: false, size };
    }
    if (options.format === "h") {
        const header = new TextEncoder().encode("static const unsigned char MagickImage[] = {\n");
        yield header;
        let size = header.length;
        for await (const bytes of encodeStoredRaster(image, storage, signal, { ...options, format: "pnm" })) {
            for (const chunk of cHeaderBytes(bytes)) { size += chunk.length; yield chunk; }
        }
        const footer = new TextEncoder().encode("};\n");
        yield footer;
        return { format: "raw", width: image.width, height: image.height, channels: image.channels, premultiplied: false, size: size + footer.length };
    }
    if (options.format === "mpc") {
        if (options.outputFilename === "-") throw new Error("MPC output requires a filename for its pixel cache");
        const header = mpcHeader(image); let size = header.length;
        yield header;
        for await (const chunk of mpcStoredPixels(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: image.hasAlpha ? 4 : 3, premultiplied: false, size };
    }
    if (options.format === "vicar") {
        await yieldTurn(signal);
        yield vicarHeader(image);
        const info = yield* encodeStoredImage(image, storage, signal, { format: "gray", netpbmDepth: 8 });
        return { ...info!, size: info!.size + 4096 };
    }
    if (options.format === "yuv") {
        let size = 0;
        for await (const chunk of encodeYuvFromStorage(image, storage, signal, options)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 3, premultiplied: false, size };
    }
    if (options.format === "pal") {
        let size = 0;
        for await (const chunk of encodePalFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 3, premultiplied: false, size };
    }
    if (options.format === "isobrl" || options.format === "isobrl6") {
        let size = 0;
        for await (const chunk of encodeIsobrlFromStorage(image, storage, signal, options.format === "isobrl6" ? 3 : 4)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "aai") {
        let size = 0;
        for (let index = 0; index < (image.rawFrames?.length ?? 1); index++) {
            await yieldTurn(signal);
            const frame = image.rawFrames ? await image.rawFrames.at(index) : image;
            yield aaiHeader(frame); size += 8;
            for await (const chunk of encodeStoredImage(frame, storage, signal, { format: "bgra", netpbmDepth: 8 })) {
                for (let i = 3; i < chunk.length; i += 4) if (chunk[i] === 255) chunk[i] = 254;
                size += chunk.length;
                yield chunk;
            }
        }
        return { format: "raw", width: image.width, height: image.height, channels: 4, premultiplied: false, size };
    }
    if (options.format === "cip") {
        let size = 0;
        for await (const chunk of encodeCipFromStorage(image, storage, signal, options)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "jbig") {
        let size = 0;
        for await (const chunk of encodeJbigFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "rgf") {
        let size = 0;
        for await (const chunk of encodeRgfFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "pict") {
        let size = 0;
        for await (const chunk of encodePictFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 4, premultiplied: false, size };
    }
    if (options.format === "sgi") {
        let size = 0, channels = 0;
        for (let index = 0; index < (image.rawFrames?.length ?? 1); index++) {
            const frame = image.rawFrames ? await image.rawFrames.at(index) : image;
            for await (const chunk of encodeSgiFromStorage(frame, storage, signal, options.netpbmDepth, options.sgiRle)) {
                if (size === 0) channels = chunk[11]!;
                size += chunk.length; yield chunk;
            }
        }
        return { format: "raw", width: image.width, height: image.height, channels, premultiplied: false, size };
    }
    if (options.format === "dpx") {
        let size = 0;
        for await (const chunk of encodeDpxFromStorage(image, storage, signal, options)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: image.hasAlpha ? 4 : 3, premultiplied: false, size };
    }
    if (options.format === "pcd") {
        let size = 0;
        for await (const chunk of encodePcdFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: 768, height: 512, channels: 3, premultiplied: false, size };
    }
    if (options.format === "dcx") {
        let size = 0;
        for await (const chunk of encodeDcxFromStorage(image, storage, signal, { ...options, format: "pcx" })) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 3, premultiplied: false, size };
    }
    if (options.format === "dds") {
        let size = 0;
        for await (const chunk of encodeDdsFromStorage(image, storage, signal, options)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: image.hasAlpha ? 4 : 3, premultiplied: false, size };
    }
    if (options.format === "brf") {
        let size = 0;
        for await (const chunk of encodeBrfFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "bayer") {
        let size = 0;
        for await (const chunk of encodeBayerFromStorage(image, storage, signal, options)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "sf3") {
        let size = 0;
        for await (const chunk of encodeSf3FromStorage(image, storage, signal, options.netpbmDepth)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 3, premultiplied: false, size };
    }
    if (options.format === "avs") {
        let size = 0;
        for await (const chunk of encodeAvsFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 4, premultiplied: false, size };
    }
    if (options.format === "pgx") {
        await yieldTurn(signal);
        const { header, encoding } = pgxEncoding(image, options);
        yield header;
        const info = yield* encodeStoredImage(image, storage, signal, encoding);
        return { ...info!, size: info!.size + header.length };
    }
    if (options.format === "mono") {
        let size = 0;
        for await (const chunk of encodeMonoFromStorage(image, storage, signal, options.endian)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size };
    }
    if (options.format === "map") {
        let size = 0;
        for await (const chunk of encodeMapFromStorage(image, storage, signal)) { size += chunk.length; yield chunk; }
        return { format: "raw", width: image.width, height: image.height, channels: 3, premultiplied: false, size };
    }
    if (options.format !== "strimg" && options.format !== "farbfeld" && !isRawCoder(options.format)) {
        let quality = options.quality ?? 92;
        if (options.format === "webp" && options.lossless === false && (options.webpTargetSize ?? 0) > 0) {
            const search = webpTargetQualities(options);
            let next = search.next();
            while (!next.done) {
                let size = 0;
                for await (const chunk of encodeStoredRaster(image, storage, signal, { ...options, format: "webp", quality: next.value, synthesizeExif: false })) size += chunk.length;
                next = search.next(size);
            }
            return yield* encodeStoredRaster(image, storage, signal, { ...options, format: "webp", quality: next.value, synthesizeExif: false });
        }
        if (options.format === "jpeg" && options.jpegExtent !== undefined) {
            let low = 1, high = Math.floor(quality), best = 1;
            while (low <= high) {
                const trial = quality;
                let size = 0;
                for await (const chunk of encodeStoredRaster(image, storage, signal, { ...options, format: "jpeg", quality: trial, chromaSubsampling: trial < 90 ? "4:2:0" : "4:4:4", synthesizeExif: false })) size += chunk.length;
                if (size <= options.jpegExtent) { best = trial; low = trial + 1; }
                else high = trial - 1;
                quality = Math.floor((low + high) / 2);
            }
            quality = best;
        }
        return yield* encodeStoredRaster(image, storage, signal, { ...options, format: options.format, ...(options.format === "jpeg" && options.jpegExtent !== undefined ? { quality, chromaSubsampling: quality < 90 ? "4:2:0" : "4:4:4" } : {}), synthesizeExif: false });
    }
    if (image.rawFrames && options.rawInterlace !== "partition") {
        let size = 0;
        let info: OutputInfo | undefined;
        for (let index = 0; index < image.rawFrames.length; index++) {
            await yieldTurn(signal);
            info = yield* encodeStoredImage(await image.rawFrames.at(index), storage, signal, options);
            size += info!.size;
        }
        return { ...info!, size };
    }
    let size = options.format === "farbfeld" ? 16 : 0;
    const channels = (options.format.startsWith("gray") ? 1 : options.format.startsWith("cmyk") ? 4 : 3) + (options.format === "farbfeld" || options.format.endsWith("a") || (options.format === "rgbo" && options.rawInterlace !== "plane" && options.rawInterlace !== "partition") ? 1 : 0);
    const packedChannels = Array.from({ length: channels }, (_, channel) => channel);
    const rawFrames = image.rawFrames;
    for (let plane = 0; plane < (rawFrames ? channels : 1); plane++) {
        for (let frame = 0; frame < (rawFrames?.length ?? 1); frame++) {
            if (rawFrames) image = await rawFrames.at(frame);
            const workingColorspace = options.format.startsWith("ycbcr") || options.format === "farbfeld" || image.space === "cmyk" && (options.format.startsWith("cmyk") || options.format === "rgb" || options.format === "rgba" || options.format === "rgbo");
            const pixels = image.width * image.height;
            const depth = options.tiffFloatDepth ?? options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
            const packed = depth === 1 || depth === 2 || depth === 4 || depth > 8 && depth < 16;
            const workingPosition = options.tiffFloatDepth || options.format.startsWith("cmyk") || options.format === "farbfeld" || options.format === "gray" && (depth === 10 || depth === 12) ? image.storedEvaluateSamples : undefined;
            const chunkPixels = workingColorspace || workingPosition !== undefined ? 512 : image.storedData16 ? 2048 : 4096;
            const spanPixels = options.rawInterlace === "line" ? image.width : pixels;
            // Finish each row/channel run before advancing, even when it spans several reads.
            for (let start = 0; start < pixels; start += spanPixels) {
                for (let channel = rawFrames ? plane : 0; channel < (rawFrames ? plane + 1 : options.rawInterlace ? channels : 1); channel++) {
                    for (let pixel = start; pixel < start + spanPixels;) {
                        await yieldTurn(signal);
                        // Chunk sizes are byte-aligned; only the last chunk of a packed row adds padding.
                        const count = Math.min(chunkPixels, start + spanPixels - pixel, packed ? image.width - pixel % image.width : Infinity);
                        const data = new Uint8Array(await storage.read(image.position + pixel * 4, count * 4, { signal }));
                        if (data.length !== count * 4) throw new Error("Truncated raw pixel storage");
                        let data16: Uint16Array | undefined;
                        if (image.storedData16) {
                            const bytes = await storage.read(image.storedData16.position + pixel * 8, count * 8, { signal });
                            if (bytes.length !== count * 8) throw new Error("Truncated raw sample storage");
                            data16 = new Uint16Array(new Uint8Array(bytes).buffer);
                        }
                        let hueSamples: Float64Array | undefined;
                        if (workingColorspace && image.storedHueSamples !== undefined) {
                            const bytes = await storage.read(image.storedHueSamples + pixel * 32, count * 32, { signal });
                            if (bytes.length !== count * 32) throw new Error("Truncated raw ink storage");
                            hueSamples = new Float64Array(new Uint8Array(bytes).buffer);
                        }
                        let evaluateSamples: Float64Array | undefined;
                        if (workingPosition !== undefined) {
                            const bytes = await storage.read(workingPosition + pixel * 32, count * 32, { signal });
                            if (bytes.length !== count * 32) throw new Error("Truncated raw working sample storage");
                            evaluateSamples = new Float64Array(new Uint8Array(bytes).buffer);
                        }
                        const encoded = encodeRawPixels({ ...image, width: count, height: 1, data, ...(data16 ? { data16 } : {}), ...(hueSamples ? { hueSamples } : {}), ...(evaluateSamples ? { evaluateSamples } : {}) }, options, options.rawInterlace ? [channel] : packedChannels);
                        size += encoded.length;
                        pixel += count;
                        yield encoded;
                    }
                }
            }
        }
    }
    return { format: "raw", width: image.width, height: image.height, channels, premultiplied: false, size };
}
