import { decodeJpegToStorage, readJpegMetadata } from "@poe-code/image-ast/portable";
import { yuv420pToRgba, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type RectFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* coverRect(
  frames: Iterable<RectFrame> | AsyncIterable<RectFrame>, argument: string,
  budget: MediaBudgetTracker, readFile: (filename: string) => Promise<Uint8Array>,
  signal = new AbortController().signal
): AsyncGenerator<RectFrame> {
  const options = { cover: "", mode: "blur" };
  const names = Object.keys(options);
  for (const [position, part] of (argument ? argument.split(":") : []).entries()) {
    const equal = part.indexOf("=");
    const name = equal < 0 ? names[position] : part.slice(0, equal);
    if (!name || !Object.hasOwn(options, name)) throw new Error(`cover_rect: unsupported option ${name}`);
    options[name as keyof typeof options] = (equal < 0 ? part : part.slice(equal + 1)).trim();
  }
  if (!["cover", "0", "blur", "1"].includes(options.mode)) throw new Error("cover_rect: invalid mode");
  const blur = options.mode === "blur" || options.mode === "1";
  if (!blur && !options.cover) throw new Error("cover_rect: cover filename not set");
  let referenceBytes = 0, frameBytes = 0;
  try {
    let reference: Uint8Array | undefined;
    let coverWidth = 0, coverHeight = 0;
    if (!blur) {
      await yieldTurn(signal); signal.throwIfAborted(); budget.checkCpu();
      const bytes = await readFile(options.cover);
      budget.checkInputBytes(bytes.length);
      // The decoder uses 32 backing-cache pages, two entropy pages and bounded row/table scratch.
      referenceBytes = 256 * 1024 + bytes.length;
      budget.allocateMemory(referenceBytes);
      const meta = readJpegMetadata(bytes);
      if (meta.channels !== 3 || meta.jpegSamplingFactor !== "2x2,1x1,1x1") {
        throw new Error("cover_rect: cover image is not a YUV420 JPEG");
      }
      budget.recordFrame(meta.width, meta.height);
      const regions: { position: number; data: Uint8Array }[] = [];
      let end = 0;
      const image = await decodeJpegToStorage({ size: bytes.length,
        async read(position, length) {
          signal.throwIfAborted(); budget.checkCpu();
          return bytes.subarray(position, position + length);
        }
      }, {
        allocate(length) {
          referenceBytes += length;
          budget.allocateMemory(length);
          const position = end;
          regions.push({ position, data: new Uint8Array(length) });
          end += length;
          return position;
        },
        async read(position, length) {
          signal.throwIfAborted(); budget.checkCpu();
          const region = regions.find(region => position >= region.position && position + length <= region.position + region.data.length)!;
          return region.data.subarray(position - region.position, position - region.position + length);
        },
        async write(position, data) {
          signal.throwIfAborted(); budget.checkCpu();
          const region = regions.find(region => position >= region.position && position + data.length <= region.position + region.data.length)!;
          region.data.set(data, position - region.position);
        }
      }, signal, { jpegFancyUpsampling: false },
      // Keep decoded Y/Cb/Cr samples; RGB conversion would lose their original values.
      (y, cb, cr) => y | ((cb + 128) << 8) | ((cr + 128) << 16));
      reference = regions.find(region => region.position === image.position)!.data;
      regions.length = 0;
      budget.releaseMemory(referenceBytes - reference.length);
      referenceBytes = reference.length;
      coverWidth = image.width; coverHeight = image.height;
    }
    let count = 0;
    for await (const frame of frames) {
      if (count++ % 1024 === 0) await yieldTurn(signal);
      signal.throwIfAborted(); budget.checkCpu();
      const values = ["x", "y", "w", "h"].map(key => frame.filterMetadata?.[`lavfi.rect.${key}`]);
      if (values.some(value => {
        if (value === undefined || !Number.isSafeInteger(Number(value))) return true;
        const text = value.trimStart();
        const digits = text[0] === "+" || text[0] === "-" ? text.slice(1) : text;
        return !digits || [...digits].some(character => character < "0" || character > "9");
      })) {
        yield frame; continue;
      }
      let [x, y, width, height] = values.map(value => Number(value)) as [number, number, number, number];
      if (x < 0) { width += x; x = 0; }
      if (y < 0) { height += y; y = 0; }
      width = Math.min(width, frame.width - x); height = Math.min(height, frame.height - y);
      if (blur && (width <= 0 || height <= 0)) { yield frame; continue; }
      if (!blur && (width <= 0 || height <= 0 || width !== coverWidth || height !== coverHeight)) {
        throw new Error("cover_rect: rectangle dimensions must match the cover image");
      }
      const native = frame.native;
      if (!native || native.rgba !== frame.data || native.width !== frame.width || native.height !== frame.height ||
        ![0, 12].includes(native.format)) throw new Error("cover_rect: requires retained YUV420 input");
      const luma = frame.width * frame.height;
      const chromaWidth = Math.ceil(frame.width / 2), chromaHeight = Math.ceil(frame.height / 2);
      const chroma = chromaWidth * chromaHeight;
      budget.recordFrame(frame.width, frame.height);
      const scratchBytes = frame.width * 8;
      frameBytes = native.pixels.length + frame.data.length + scratchBytes;
      budget.allocateMemory(frameBytes);
      const pixels = new Uint8Array(native.pixels.length);
      const data = new Uint8Array(frame.data.length);
      for (let offset = 0; offset < pixels.length; offset += 4096) {
        await yieldTurn(signal); signal.throwIfAborted(); budget.checkCpu();
        pixels.set(native.pixels.subarray(offset, offset + 4096), offset);
      }
      for (let plane = 0; plane < 3; plane++) {
        const shift = plane === 0 ? 0 : 1;
        const columns = Math.ceil(width / (1 << shift)), rows = Math.ceil(height / (1 << shift));
        const stride = plane === 0 ? frame.width : chromaWidth;
        const start = plane === 0 ? 0 : luma + (plane - 1) * chroma;
        const left = x >> shift, top = y >> shift;
        const right = left + columns, bottom = top + rows;
        const planeHeight = plane === 0 ? frame.height : chromaHeight;
        for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
          if ((row * columns + column) % 4096 === 0) {
            await yieldTurn(signal); signal.throwIfAborted(); budget.checkCpu();
          }
          const position = start + (top + row) * stride + left + column;
          if (!blur) {
            pixels[position] = reference![(((row << shift) * width + (column << shift)) * 4) + plane]!;
            continue;
          }
          // Read unchanged boundary samples, with inverse-distance integer weights.
          const wl = left > 0 ? Math.floor(65536 / (column + 1)) : 0;
          const wr = right < stride ? Math.floor(65536 / (columns - column)) : 0;
          const wt = top > 0 ? Math.floor(65536 / (row + 1)) : 0;
          const wb = bottom < planeHeight ? Math.floor(65536 / (rows - row)) : 0;
          const weights = wl + wr + wt + wb;
          if (weights > 0) {
            const sum = (wl ? wl * native.pixels[start + (top + row) * stride + left - 1]! : 0) +
              (wr ? wr * native.pixels[start + (top + row) * stride + right]! : 0) +
              (wt ? wt * native.pixels[start + (top - 1) * stride + left + column]! : 0) +
              (wb ? wb * native.pixels[start + bottom * stride + left + column]! : 0);
            pixels[position] = Math.floor((sum + weights / 2) / weights);
          }
        }
      }
      // Convert two rows at a time so cancellation and CPU caps also cover RGBA regeneration.
      for (let row = 0; row < frame.height; row += 2) {
        await yieldTurn(signal); signal.throwIfAborted(); budget.checkCpu();
        const rows = Math.min(2, frame.height - row), c = row / 2 * chromaWidth;
        data.set(yuv420pToRgba(pixels.subarray(row * frame.width, (row + rows) * frame.width),
          pixels.subarray(luma + c, luma + c + chromaWidth), pixels.subarray(luma + chroma + c, luma + chroma + c + chromaWidth),
          frame.width, rows, 1, 1, native.fullRange !== 0), row * frame.width * 4);
      }
      budget.releaseMemory(scratchBytes);
      frameBytes = 0; // The output retains these buffers; only decoder scratch belongs to the filter.
      yield { ...frame, data, native: { ...native, pixels, rgba: data } };
    }
  } finally {
    budget.releaseMemory(referenceBytes + frameBytes);
  }
}
