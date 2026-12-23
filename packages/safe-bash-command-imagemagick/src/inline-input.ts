interface InlineRead { offset: number; length: number; }

/** Expose local PNG base64 as seekable bytes without copying the whole URI. */
export function* inlinePngInput(size: number): Generator<InlineRead, {
    size: number;
    read(position: number, length: number): Generator<InlineRead, Uint8Array, Uint8Array>;
}, Uint8Array> {
    const prefix = "data:image/png;base64,";
    const header = yield { offset: 0, length: Math.min(prefix.length + 11, size) };
    if (new TextDecoder().decode(header) !== prefix + "iVBORw0KGgo")
        throw new Error("INLINE input requires a PNG base64 data URI");
    // Local text files may end in whitespace; the payload itself stays seekable.
    let end = size, tail: Uint8Array = new Uint8Array();
    while (end > prefix.length) {
        const start = Math.max(prefix.length, end - 4096);
        tail = yield { offset: start, length: end - start };
        let length = tail.length;
        while (length && [9, 10, 12, 13, 32].includes(tail[length - 1]!)) length--;
        end = start + length;
        if (length) { tail = tail.subarray(0, length); break; }
    }
    const encodedSize = end - prefix.length;
    if (encodedSize % 4 !== 0 || encodedSize < 12)
        throw new Error("Invalid INLINE base64 length");
    const padding = tail.at(-1) === 61 ? tail.at(-2) === 61 ? 2 : 1 : 0;
    const decodedSize = encodedSize / 4 * 3 - padding;
    return { size: decodedSize, *read(position, length) {
        if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 0 || position + length > decodedSize)
            throw new RangeError("Invalid INLINE input range");
        const output = new Uint8Array(length);
        const first = Math.floor(position / 3) * 4, last = Math.ceil((position + length) / 3) * 4;
        for (let offset = first; offset < last; offset += 16384) {
            const bytes = yield { offset: prefix.length + offset, length: Math.min(16384, last - offset) };
            const text = atob(new TextDecoder().decode(bytes));
            if (text.length !== Math.min(bytes.length / 4 * 3, decodedSize - offset / 4 * 3))
                throw new Error("Invalid INLINE base64 payload");
            const start = Math.max(position, offset / 4 * 3), end = Math.min(position + length, offset / 4 * 3 + text.length);
            for (let index = start; index < end; index++) output[index - position] = text.charCodeAt(index - offset / 4 * 3);
        }
        return output;
    } };
}
