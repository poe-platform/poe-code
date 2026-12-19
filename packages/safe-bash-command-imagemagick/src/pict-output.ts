import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";

/** QuickDraw v2 DirectBitsRect, with four 8-bit component planes per row. */
function* pictChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha">): Generator<Uint8Array | { offset: number; length: number }, void, Uint8Array> {
    const { width, height } = image, rowBytes = width * 4;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 8191 || height < 1 || height > 32767) throw new Error("PICT dimensions exceed QuickDraw row or rectangle limits");
    // Literal PackBits packets keep both row size and total output size known.
    const packedSize = rowBytes + Math.ceil(rowBytes / 128);
    const prefixSize = rowBytes > 250 ? 2 : 1;
    const encodedRowSize = rowBytes < 8 ? rowBytes : prefixSize + packedSize;
    const pixelSize = height * encodedRowSize;
    const header = new Uint8Array(634), view = new DataView(header.buffer);
    const rectangle = (at: number) => { view.setUint16(at + 4, height); view.setUint16(at + 6, width); };
    view.setUint16(512, (header.length + pixelSize + pixelSize % 2 + 2) & 0xffff);
    rectangle(514);
    view.setUint16(522, 0x11); view.setUint16(524, 0x02ff);
    view.setUint16(526, 0x0c00); view.setUint32(528, 0xfffe0000);
    view.setUint32(532, 72 * 65536); view.setUint32(536, 72 * 65536);
    rectangle(540);
    view.setUint16(552, 1); view.setUint16(554, 10); rectangle(556);
    view.setUint16(564, 0x9a); view.setUint32(566, 0xff);
    view.setUint16(570, 0x8000 | rowBytes); rectangle(572);
    view.setUint16(582, 4); // packType: component PackBits
    view.setUint32(588, 72 * 65536); view.setUint32(592, 72 * 65536);
    view.setUint16(596, 16); view.setUint16(598, 32);
    view.setUint16(600, 4); view.setUint16(602, 8);
    rectangle(616); rectangle(624); view.setUint16(632, 0x40);
    yield header;
    for (let y = 0; y < height; y++) {
        const rgba = yield { offset: y * rowBytes, length: rowBytes };
        const row = new Uint8Array(encodedRowSize);
        let at = 0;
        if (rowBytes >= 8) {
            if (prefixSize === 2) row[at++] = packedSize >>> 8;
            row[at++] = packedSize & 255;
        }
        for (let i = 0; i < rowBytes; i++) {
            if (rowBytes >= 8 && i % 128 === 0) row[at++] = Math.min(128, rowBytes - i) - 1;
            const plane = Math.floor(i / width), x = i % width;
            row[at++] = plane === 0 ? (image.hasAlpha ? rgba[x * 4 + 3]! : 255) : rgba[x * 4 + plane - 1]!;
        }
        yield row;
    }
    yield pixelSize % 2 ? new Uint8Array([0, 0, 255]) : new Uint8Array([0, 255]);
}

export function* encodePictImageSteps(image: RgbaImage): Generator<void, Uint8Array> {
    const steps = pictChunks(image);
    let next = steps.next();
    // Validate the geometry before allocating the complete buffered result.
    const rowBytes = image.width * 4;
    const rowSize = rowBytes < 8 ? rowBytes : rowBytes + Math.ceil(rowBytes / 128) + (rowBytes > 250 ? 2 : 1);
    const size = image.height * rowSize;
    const output = new Uint8Array(634 + size + size % 2 + 2);
    let offset = 0;
    while (!next.done) {
        yield;
        if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
        else next = steps.next(image.data.subarray(next.value.offset, next.value.offset + next.value.length));
    }
    return output;
}

export async function* encodePictFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // One source row, one storage read span, one encoded row, and the header can coexist.
    const release = storage.memoryBudget?.reserve(634 + 16384 + 2 * image.width * 4 + Math.ceil(image.width * 4 / 128) + 2);
    try {
        const steps = pictChunks(image);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { offset, length } = next.value;
                const data = new Uint8Array(length);
                for (let at = 0; at < length; at += 16384) {
                    await yieldTurn(signal);
                    const count = Math.min(16384, length - at);
                    const chunk = await storage.read(image.position + offset + at, count, { signal });
                    if (chunk.length !== count) throw new Error("Truncated PICT pixel storage");
                    data.set(chunk, at);
                }
                next = steps.next(data);
            }
        }
    } finally { release?.(); }
}
