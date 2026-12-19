import { encodeImage, encodeStoredImage, type OutputEncodeOptions, type ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RawImage, StoredRawImage } from "./raw-output.js";

function directory(pages: number): Uint8Array {
    // The last of 1024 offsets must remain zero to terminate the directory.
    if (!Number.isInteger(pages) || pages < 1 || pages > 1023) throw new RangeError("DCX supports 1 to 1023 pages");
    const bytes = new Uint8Array(4100);
    new DataView(bytes.buffer).setUint32(0, 987654321, true);
    return bytes;
}

export function encodeDcxImage(image: RawImage, options: OutputEncodeOptions): Uint8Array {
    const frames = image.rawFrames ?? [image], header = directory(frames.length), view = new DataView(header.buffer);
    const pages: Uint8Array[] = [];
    let size = header.length;
    for (const [index, frame] of frames.entries()) {
        view.setUint32(4 + index * 4, size, true);
        const page = encodeImage(frame, { ...options, format: "pcx" }).data;
        size += page.length;
        if (size > 0xffffffff) throw new RangeError("DCX exceeds 32-bit page offsets");
        pages.push(page);
    }
    const bytes = new Uint8Array(size);
    bytes.set(header);
    for (const [index, page] of pages.entries()) bytes.set(page, view.getUint32(4 + index * 4, true));
    return bytes;
}

export async function* encodeDcxFromStorage(image: StoredRawImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, options: OutputEncodeOptions): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Directory plus a 4 KiB pixel span and its RLE output, including row padding.
    const release = storage.memoryBudget?.reserve(4100 + 4096 + 2050);
    try {
        const count = image.rawFrames?.length ?? 1, header = directory(count), view = new DataView(header.buffer);
        let size = header.length;
        // Count first so the directory precedes its pages without buffering the file.
        for (let index = 0; index < count; index++) {
            await yieldTurn(signal);
            view.setUint32(4 + index * 4, size, true);
            const frame = image.rawFrames ? await image.rawFrames.at(index) : image;
            for await (const chunk of encodeStoredImage(frame, storage, signal, { ...options, format: "pcx" })) {
                await yieldTurn(signal);
                size += chunk.length;
                if (size > 0xffffffff) throw new RangeError("DCX exceeds 32-bit page offsets");
            }
        }
        yield header;
        for (let index = 0; index < count; index++) {
            await yieldTurn(signal);
            const frame = image.rawFrames ? await image.rawFrames.at(index) : image;
            for await (const chunk of encodeStoredImage(frame, storage, signal, { ...options, format: "pcx" })) {
                await yieldTurn(signal);
                yield chunk;
            }
        }
    } finally { release?.(); }
}
