import { parseNetpbmHeader } from "@poe-code/image-ast/portable";
import { yuv420pToRgba, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function* removelogo(
  frames: Iterable<MediaVideoFrame> | AsyncIterable<MediaVideoFrame>, argument: string,
  budget: MediaBudgetTracker, readFile: (filename: string) => Promise<Uint8Array>, signal?: AbortSignal
): AsyncGenerator<MediaVideoFrame> {
  let filename = "";
  for (const [position, option] of (argument ? argument.split(":") : []).entries()) {
    const equal = option.indexOf("=");
    const key = equal < 0 && position === 0 ? "filename" : option.slice(0, equal);
    if (key !== "filename" && key !== "f") throw new Error(`removelogo: unsupported option ${key}`);
    filename = (equal < 0 ? option : option.slice(equal + 1)).trim();
  }
  if (!filename) throw new Error("removelogo: mask filename not set");
  let maskBytes = 0, frameBytes = 0;
  try {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const bytes = await readFile(filename);
    budget.checkInputBytes(bytes.length);
    const header = parseNetpbmHeader(bytes);
    if (header.magic !== "P5" || header.maxval !== 255) throw new Error("removelogo: requires an 8-bit binary PGM mask");
    const { width, height } = header;
    const size = width * height, chromaWidth = Math.ceil(width / 2), chromaHeight = Math.ceil(height / 2);
    const chromaSize = chromaWidth * chromaHeight;
    if (header.dataOffset + size > bytes.length) throw new Error("removelogo: truncated mask");
    budget.recordFrame(width, height);
    maskBytes = bytes.length + chromaSize;
    budget.allocateMemory(maskBytes);
    const lumaMask = bytes.subarray(header.dataOffset, header.dataOffset + size);
    const chromaMask = new Uint8Array(chromaSize);
    for (let i = 0; i < size; i++) {
      if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      if (lumaMask[i]) chromaMask[Math.floor(i / width / 2) * chromaWidth + Math.floor(i % width / 2)] = 1;
    }
    // Isolated marks have exactly four unmasked axial neighbors on each plane.
    // Reject larger regions rather than applying this kernel to a different mask shape.
    for (const [mask, columns, rows] of [[lumaMask, width, height], [chromaMask, chromaWidth, chromaHeight]] as const) {
      for (let i = 0; i < mask.length; i++) {
        if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        if (!mask[i]) continue;
        const x = i % columns, y = Math.floor(i / columns);
        if (!x || !y || x === columns - 1 || y === rows - 1 ||
            mask[i - 1] || mask[i + 1] || mask[i - columns] || mask[i + columns]) {
          throw new Error("removelogo: requires isolated interior marks on luma and chroma planes");
        }
      }
    }
    for await (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (frame.width !== width || frame.height !== height) throw new Error("removelogo: mask dimensions must match the video");
      const native = frame.native;
      if (!native || native.rgba !== frame.data || native.width !== width || native.height !== height ||
          ![0, 12].includes(native.format) || native.pixels.length !== size + 2 * chromaSize) {
        throw new Error("removelogo: requires retained 8-bit YUV420 input");
      }
      budget.recordFrame(width, height);
      budget.recordFrame(chromaWidth, chromaHeight);
      budget.recordFrame(chromaWidth, chromaHeight);
      const scratchBytes = width * 8;
      frameBytes = native.pixels.length + size * 4 + scratchBytes;
      budget.allocateMemory(frameBytes);
      const pixels = new Uint8Array(native.pixels.length), data = new Uint8Array(size * 4);
      for (let plane = 0; plane < 3; plane++) {
        const mask = plane === 0 ? lumaMask : chromaMask;
        const columns = plane === 0 ? width : chromaWidth;
        const offset = plane === 0 ? 0 : size + (plane - 1) * chromaSize;
        for (let i = 0; i < mask.length; i++) {
          if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const p = offset + i;
          pixels[p] = mask[i] ? (native.pixels[p - 1]! + native.pixels[p + 1]! +
            native.pixels[p - columns]! + native.pixels[p + columns]! + 2) >> 2 : native.pixels[p]!;
        }
      }
      // Two-row conversion bounds scratch storage and yields between chroma rows.
      for (let row = 0; row < height; row += 2) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const rows = Math.min(2, height - row), c = row / 2 * chromaWidth;
        data.set(yuv420pToRgba(pixels.subarray(row * width, (row + rows) * width),
          pixels.subarray(size + c, size + c + chromaWidth), pixels.subarray(size + chromaSize + c, size + chromaSize + c + chromaWidth),
          width, rows, 1, 1, native.fullRange !== 0), row * width * 4);
      }
      budget.releaseMemory(scratchBytes);
      frameBytes = 0;
      yield { ...frame, data, native: { ...native, pixels, rgba: data } };
    }
  } finally {
    budget.releaseMemory(maskBytes + frameBytes);
  }
}
