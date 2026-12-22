// Present headerless samples as Netpbm or MIFF for both decoding paths.
export function rawRasterInput(width: number, height: number, depth: number, endian: string, byteLength: number, layout: 1 | 2 | 3 | 4 | 5 | "ycbcr" | "ycbcra" | "rgba" | "rgbo" | "bgr" | "bgra" | "bgro" | "r" | "g" | "b" | "a" | "o" | "c" | "m" | "y" | "k", offset = 0, interlace: "none" | "plane" | "line" | "partition" = "none", floatingPoint = false, extract?: { width?: number; height?: number; x: number; y: number }, scenes?: number[][], options?: Record<string, string>) {
    let minimum = Number.parseFloat(options?.["quantum:minimum"] ?? "0") || 0;
    const maximum = Number.parseFloat(options?.["quantum:maximum"] ?? "1") || 0;
    // Equal nonzero endpoints mean a zero-based range ending at that value.
    if (minimum === maximum) minimum = 0;
    const scale = options?.["quantum:scale"] === undefined
        ? maximum === minimum ? 0 : 65535 / (maximum - minimum)
        : Number.parseFloat(options["quantum:scale"]) || 0;
    const ycbcr = layout === "ycbcr" || layout === "ycbcra";
    const channels = ycbcr ? layout === "ycbcra" ? 4 : 3 : typeof layout === "string" ? layout.length : layout;
    const minIsWhite = depth === 1 && channels === 1 && options?.["quantum:polarity"]?.toLowerCase() === "min-is-white";
    const bgr = typeof layout === "string" && layout.startsWith("bgr"), sampleBytes = Math.min(depth, 16) / 8, pixelBytes = channels * sampleBytes;
    const coder = typeof layout === "string" ? layout.toUpperCase() : channels === 1 ? "GRAY" : channels === 2 ? "GRAYA" : channels === 3 ? "RGB" : channels === 4 ? "CMYK" : "CMYKA";
    if (interlace === "line" && layout === 1) throw new Error("ImageDoesNotHaveAnAlphaChannel in GRAY input");
    const packed = layout === 1 && Number.isInteger(depth) && depth > 0 && depth < 8 || layout === 2 && interlace === "none" && Number.isInteger(depth) && depth > 0 && depth < 8 || (depth === 10 || depth === 12) && interlace === "none" && (layout === "bgr" || layout === "rgba" || layout === "bgra" || layout === "rgbo") || depth === 4 && interlace === "none" || (depth === 1 || depth === 2 || depth === 4 || depth === 10 || depth === 12) && (channels === 1 || layout === 3) || layout === 3 && Number.isInteger(depth) && depth > 8 && depth < 16;
    if (floatingPoint ? depth !== 16 && depth !== 32 && depth !== 64 : !packed && depth !== 8 && depth !== 16 && depth !== 32 && depth !== 64) throw new Error(`unsupported ${coder} input depth '${depth}'`);
    const rowChannels = packed && interlace !== "none" ? 1 : channels;
    const rowSamples = width * channels, rowLength = Math.ceil(width * rowChannels * depth / 8);
    // Native GRAYA Line reads gray, alpha and two unused channel spans per row.
    const frameLength = rowLength * height * (channels / rowChannels) * (interlace === "line" && layout === 2 ? 2 : 1), decodedLength = rowSamples * height * Math.ceil(Math.min(depth, 16) / 8);
    if (!Number.isSafeInteger(decodedLength) || !Number.isSafeInteger(frameLength) || frameLength > byteLength - offset || !Number.isSafeInteger(offset) || offset < 0) throw new Error(`unexpected end-of-file in ${coder} input`);
    // Ignore an incomplete trailing frame only when every requested scene precedes it.
    if (interlace === "none" && (byteLength - offset) % frameLength >= rowLength &&
        (!scenes || scenes.some(range => range.some(page => page < 0 || page >= Math.floor((byteLength - offset) / frameLength))))) throw new Error(`unexpected end-of-file in ${coder} input`);
    const header = new TextEncoder().encode(ycbcr
        ? `id=ImageMagick class=DirectClass colorspace=YCbCr matte=${channels === 4 ? "True" : "False"} columns=${width} rows=${height} depth=${Math.max(8, Math.min(16, depth))}\n:\x1a`
        : typeof layout !== "string" && channels >= 4
        ? `id=ImageMagick class=DirectClass colorspace=CMYK matte=${channels === 5 ? "True" : "False"} columns=${width} rows=${height} depth=${Math.max(8, Math.min(16, depth))}\n:\x1a`
        : channels === 2 || channels === 4
        ? `P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${channels}\nMAXVAL ${depth <= 8 ? 255 : 65535}\nTUPLTYPE ${channels === 2 ? "GRAYSCALE_ALPHA" : "RGB_ALPHA"}\nENDHDR\n`
        : `P${channels === 1 ? 5 : 6}\n${width} ${height}\n${depth <= 8 ? 255 : 65535}\n`);
    // Explicit Undefined uses MSB order; callers resolve an omitted -endian to LSB.
    const swap = !floatingPoint && depth === 16 && endian === "lsb";
    const raw = {
        size: header.length + decodedLength,
        pages: interlace === "partition" ? 1 : Math.floor((byteLength - offset) / frameLength),
        *read(position: number, size: number, page = 0): Generator<{ position: number; length: number; channel: number }, Uint8Array, Uint8Array> {
            const bytes = new Uint8Array(size);
            const headerLength = Math.max(0, Math.min(size, header.length - position));
            bytes.set(header.subarray(position, position + headerLength));
            if (headerLength < size) {
                const start = Math.max(0, position - header.length), end = start + size - headerLength;
                if (packed) {
                    // Packed samples are MSB-first, regardless of -endian; padding ends each channel row.
                    const sampleBytes = depth < 8 ? 1 : 2;
                    const lastPixel = Math.ceil(end / (channels * sampleBytes));
                    for (let pixel = Math.floor(start / (channels * sampleBytes)); pixel < lastPixel;) {
                        const row = Math.floor(pixel / width);
                        const limit = Math.min(lastPixel, pixel + 1024, (row + 1) * width);
                        const firstSample = (pixel % width) * rowChannels;
                        const count = (limit - pixel) * rowChannels;
                        const firstByte = Math.floor(firstSample * depth / 8);
                        const length = Math.ceil((firstSample + count) * depth / 8) - firstByte;
                        for (let channel = 0; channel < channels / rowChannels; channel++) {
                            const sourceRow = interlace === "plane" ? channel * height + row : interlace === "line" ? row * channels + channel : row;
                            const input = yield { channel: interlace === "partition" ? channel : 0, position: offset + page * frameLength / (interlace === "partition" ? channels : 1) + sourceRow * rowLength + firstByte, length };
                            if (input.length !== length) throw new Error(`unexpected end-of-file in ${coder} input`);
                            for (let i = 0; i < count; i++) {
                                const bit = (firstSample + i) * depth - firstByte * 8, byte = Math.floor(bit / 8);
                                const sample = ((input[byte]! << 16 | (input[byte + 1] ?? 0) << 8 | (input[byte + 2] ?? 0)) >>> (24 - depth - bit % 8)) & (2 ** depth - 1);
                                const sampleChannel = interlace === "none" ? i % channels : channel;
                                let value = Math.round(sample * (sampleBytes === 1 ? 255 : 65535) / (2 ** depth - 1));
                                if (minIsWhite) value = 255 - value;
                                // Native bilevel GRAYA uses zero for white; alpha keeps its usual polarity.
                                if (layout === 2 && depth === 1 && sampleChannel === 0) value = 255 - value;
                                if ((layout === "bgro" || layout === "rgbo") && sampleChannel === 3) value = (sampleBytes === 1 ? 255 : 65535) - value;
                                // Native 10-bit BGRA imports RGB order; 12-bit BGRA and BGR swap red and blue.
                                const output = ((interlace === "none" ? pixel * channels + i : (pixel + i) * channels + channel) + (bgr && !(layout === "bgra" && depth === 10) && sampleChannel < 3 ? 2 - 2 * sampleChannel : 0)) * sampleBytes;
                                if (output >= start && output < end) bytes[headerLength + output - start] = sampleBytes === 1 ? value : value >>> 8;
                                if (sampleBytes === 2 && output + 1 >= start && output + 1 < end) bytes[headerLength + output + 1 - start] = value & 255;
                            }
                        }
                        pixel = limit;
                    }
                    return bytes;
                }
                if (interlace === "partition" || interlace !== "none" && channels >= 3 || (interlace === "plane" || interlace === "line") && layout === 2) {
                    const sampleBytes = Math.min(depth, 16) / 8, inputSampleBytes = depth / 8, pixelBytes = channels * sampleBytes;
                    const lastPixel = Math.ceil(end / pixelBytes);
                    for (let pixel = Math.floor(start / pixelBytes); pixel < lastPixel;) {
                        const row = Math.floor(pixel / width);
                        const limit = Math.min(lastPixel, pixel + 8192 / inputSampleBytes, interlace === "line" || interlace === "partition" && bgr ? (row + 1) * width : lastPixel);
                        const length = (limit - pixel) * sampleBytes;
                        for (let channel = 0; channel < channels; channel++) {
                            // Native BGR partition reads copy the canvas red (zero) and its final blue row.
                            const source = interlace === "partition" ? bgr && channel === 2 ? (height - 1) * width + pixel % width : pixel : interlace === "plane" ? channel * width * height + pixel : (row * (layout === 2 ? 4 : channels) + channel) * width + pixel % width;
                            const sourceChannel = bgr && channel < 3 ? 2 - channel : channel;
                            let input = yield { channel: interlace === "partition" ? sourceChannel : 0, position: offset + page * frameLength / (interlace === "partition" ? channels : 1) + source * inputSampleBytes, length: length * inputSampleBytes / sampleBytes };
                            if (input.length !== length * inputSampleBytes / sampleBytes) throw new Error(`unexpected end-of-file in ${coder} input`);
                            if (floatingPoint || depth >= 32) input = rawSamplesTo16(input, depth, endian, floatingPoint, minimum, scale);
                            // Native RGB/GRAY/CMYK partitions leave alpha zero; YCbCr imports .A.
                            const zero = interlace === "partition" && (bgr && channel === 0 || channel === channels - 1 && (layout === 2 || layout === 5 || typeof layout === "string" && channels === 4 && !ycbcr));
                            for (let i = 0; i < length; i++) {
                                // Native Plane reads RGB order for every coder; only Line swaps BGR.
                                const outputChannel = interlace === "line" && bgr && channel < 3 ? 2 - channel : channel;
                                const output = (pixel + Math.floor(i / sampleBytes)) * pixelBytes + outputChannel * sampleBytes + i % sampleBytes;
                                const value = layout === "rgbo" && interlace === "line" && channel === 3 ? 255 : input[swap ? i ^ 1 : i]!;
                                // Native CMYKA line interlace stores opacity; plane and packed layouts store alpha.
                                if (output >= start && output < end) bytes[headerLength + output - start] = zero ? 0 : layout === 5 && interlace === "line" && channel === 4 ? 255 - value : value;
                            }
                        }
                        pixel = limit;
                    }
                    return bytes;
                }
                const alignment = bgr ? pixelBytes : swap || floatingPoint || depth >= 32 ? 2 : 1;
                const alignedStart = start - start % alignment;
                const alignedEnd = Math.ceil(end / alignment) * alignment;
                const ratio = Math.max(1, depth / 16);
                const chunkBytes = Math.floor(8192 / ratio / alignment) * alignment;
                for (let cursor = alignedStart; cursor < alignedEnd; cursor += chunkBytes) {
                    const length = Math.min(chunkBytes, alignedEnd - cursor);
                    let input = yield { channel: 0, position: offset + page * frameLength + cursor * ratio, length: length * ratio };
                    if (input.length !== length * ratio) throw new Error(`unexpected end-of-file in ${coder} input`);
                    if (floatingPoint || depth >= 32) input = rawSamplesTo16(input, depth, endian, floatingPoint, minimum, scale);
                    for (let i = Math.max(start, cursor); i < Math.min(end, cursor + length); i++) {
                        const channel = Math.floor(i % pixelBytes / sampleBytes);
                        // Native floating BGR samples use RGB order; integer samples use BGR order.
                        const source = bgr && !floatingPoint && channel < 3 ? i + (2 - 2 * channel) * sampleBytes : i;
                        const value = input[(swap ? source ^ 1 : source) - cursor]!;
                        bytes[headerLength + i - start] = (layout === "bgro" || layout === "rgbo") && channel === 3 ? 255 - value : value;
                    }
                }
            }
            return bytes;
        }
    };
    if (typeof layout === "string" && channels === 1) {
        // Native named channel coders all import into red, not their named component.
        const sampleBytes = Math.ceil(Math.min(depth, 16) / 8), pixelBytes = sampleBytes * 3;
        const rgbHeader = new TextEncoder().encode(`P6\n${width} ${height}\n${depth <= 8 ? 255 : 65535}\n`);
        return {
            size: rgbHeader.length + decodedLength * 3,
            pages: raw.pages,
            *read(position: number, size: number, page = 0): Generator<{ position: number; length: number; channel: number }, Uint8Array, Uint8Array> {
                const bytes = new Uint8Array(size);
                const headerLength = Math.max(0, Math.min(size, rgbHeader.length - position));
                bytes.set(rgbHeader.subarray(position, position + headerLength));
                const start = Math.max(0, position - rgbHeader.length), end = start + size - headerLength;
                for (let pixel = Math.floor(start / pixelBytes); pixel < Math.ceil(end / pixelBytes);) {
                    const count = Math.min(4096, Math.ceil(end / pixelBytes) - pixel);
                    const samples = yield* raw.read(header.length + pixel * sampleBytes, count * sampleBytes, page);
                    for (let i = 0; i < samples.length; i++) {
                        const output = (pixel + Math.floor(i / sampleBytes)) * pixelBytes + i % sampleBytes;
                        if (output >= start && output < end) bytes[headerLength + output - start] = samples[i]!;
                    }
                    pixel += count;
                }
                return bytes;
            }
        };
    }
    if (!extract) return raw;
    const { width: columns, height: rows, x, y } = extract;
    if (!columns || !rows) throw new Error("must specify image size for GRAY input");
    const bytesPerSample = Math.ceil(Math.min(depth, 16) / 8);
    const rasterLength = columns * rows * bytesPerSample;
    if (!Number.isSafeInteger(rasterLength) || rasterLength > 0x7fffffff) throw new Error("GRAY image dimensions exceed resource limits");
    const extractedHeader = new TextEncoder().encode(`P5\n${columns} ${rows}\n${depth <= 8 ? 255 : 65535}\n`);
    return {
        size: extractedHeader.length + rasterLength,
        pages: raw.pages,
        *read(position: number, size: number, page = 0): Generator<{ position: number; length: number; channel: number }, Uint8Array, Uint8Array> {
            const bytes = new Uint8Array(size);
            const headerLength = Math.max(0, Math.min(size, extractedHeader.length - position));
            bytes.set(extractedHeader.subarray(position, position + headerLength));
            // Read only intersecting scanline spans; missing samples stay black.
            for (let cursor = headerLength; cursor < size;) {
                const offset = position + cursor - extractedHeader.length;
                const column = Math.floor(offset / bytesPerSample) % columns;
                const row = Math.floor(offset / bytesPerSample / columns) + y;
                const sourceColumn = column + x;
                let length = Math.min(size - cursor, (columns - column) * bytesPerSample - offset % bytesPerSample);
                if (sourceColumn < 0) length = Math.min(length, -sourceColumn * bytesPerSample - offset % bytesPerSample);
                else if (row >= 0 && row < height && sourceColumn < width) {
                    length = Math.min(length, (width - sourceColumn) * bytesPerSample - offset % bytesPerSample);
                    bytes.set(yield* raw.read(header.length + (row * width + sourceColumn) * bytesPerSample + offset % bytesPerSample, length, page), cursor);
                }
                cursor += length;
            }
            return bytes;
        },
    };
}

export function rawPartitionPaths(path: string, format = "rgb", scene?: number): string[] {
    const dot = path.lastIndexOf("."), slash = path.lastIndexOf("/");
    const stem = dot > slash ? path.slice(0, dot) : path;
    const channels = format === "ycbcr" ? ["Y", "Cb", "Cr"] : format === "ycbcra" ? ["Y", "Cb", "Cr", "A"]
        : [...(format === "gray" ? "G" : format === "graya" ? "GA" : (format.endsWith("o") ? format.slice(0, -1) : format).toUpperCase())];
    // Split image lists reopen each channel with the scene appended again.
    return channels.map((channel, index) => `${stem}${scene === undefined ? "" : `-${scene}`.repeat(index)}.${channel}`);
}

function rawSamplesTo16(input: Uint8Array, depth: number, endian: string, floatingPoint: boolean, minimum: number, scale: number): Uint8Array {
    const source = new DataView(input.buffer, input.byteOffset, input.byteLength), sampleBytes = depth / 8;
    const bytes = new Uint8Array(input.length / sampleBytes * 2), output = new DataView(bytes.buffer);
    for (let index = 0; index < input.length / sampleBytes; index++) {
        let value: number;
        // Native unsigned 64-bit import truncates to 32 bits before range scaling.
        if (!floatingPoint) value = depth === 64
            ? source.getUint32(index * 8 + 4) / (2 ** 64 - 1)
            : source.getUint32(index * 4, endian !== "msb") / 4294967295;
        else if (depth === 16) {
            const half = source.getUint16(index * 2, endian !== "msb"), exponent = (half >>> 10) & 31, fraction = half & 1023;
            value = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? fraction ? NaN : Infinity : (1 + fraction / 1024) * 2 ** (exponent - 15);
            if (half & 0x8000) value = -value;
        } else {
            value = depth === 32 ? source.getFloat32(index * 4, endian !== "msb") : source.getFloat64(index * 8, endian !== "msb");
            value = (value - minimum) * scale / 65535;
        }
        output.setUint16(index * 2, Number.isNaN(value) ? 0 : Math.round(Math.max(0, Math.min(1, value)) * 65535));
    }
    return bytes;
}
