import { unfilterPngRow, unfilterTiffRows } from "safe-bash-byte-codec-engine";
import { readBytes } from "@poe-code/safe-fs/contracts";
import { PdfError } from "../errors.js";
import type { PdfFilterDecodeParms } from "./filters.js";
import type { PdfMemoryBudget } from "../memory-budget.js";

export interface PdfPredictorOptions {
  readonly memoryBudget?: PdfMemoryBudget;
  readonly chunkBytes?: number;
  /** Intrinsic bytes per row, admitted before allocation or input reads. */
  readonly maxRowBytes?: number;
  readonly signal?: AbortSignal;
}

/** Decode predictors with two resident rows. Output chunks own their buffers;
 * incomplete final rows are discarded consistently with applyPredictor. */
export async function* decodePredictorChunks(input: AsyncIterable<Uint8Array>, parms: PdfFilterDecodeParms | undefined, options: PdfPredictorOptions = {}): AsyncGenerator<Uint8Array> {
  const chunkBytes = options.chunkBytes ?? 64 * 1024;
  const maximum = options.maxRowBytes ?? Infinity;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) throw new RangeError("Invalid chunkBytes");
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxRowBytes");
  const predictor = parms?.Predictor ?? 1;
  const { signal } = options;
  signal?.throwIfAborted();
  if (predictor <= 1) {
    for await (const chunk of readBytes(input, signal)) {
      for (let offset = 0; offset < chunk.length; offset += chunkBytes) {
        signal?.throwIfAborted();
        const release = options.memoryBudget?.reserve(Math.min(chunkBytes, chunk.length - offset));
        try { yield chunk.slice(offset, offset + chunkBytes); }
        finally { release?.(); }
      }
    }
    return;
  }
  const colors = parms?.Colors ?? 1;
  const bits = parms?.BitsPerComponent ?? 8;
  const columns = parms?.Columns ?? 1;
  if (!Number.isSafeInteger(colors) || colors < 1 || !Number.isSafeInteger(columns) || columns < 1 || ![1, 2, 4, 8, 16].includes(bits)) {
    throw new PdfError("E_CAPABILITY", "Invalid PDF stream predictor parameters");
  }
  if (predictor !== 2 && (predictor < 10 || predictor > 15 || !Number.isInteger(predictor))) throw new PdfError("E_CAPABILITY", `Unsupported PDF predictor: ${predictor}`);
  const samples = colors * columns;
  const rowBits = samples * bits;
  const rowBytes = Math.ceil(rowBits / 8);
  if (!Number.isSafeInteger(rowBits) || rowBytes > maximum) throw new PdfError("E_LIMIT", "PDF predictor row byte limit exceeded");
  const pixelBytes = Math.max(1, Math.ceil(colors * bits / 8));
  const png = predictor !== 2;
  const release = options.memoryBudget?.reserve(rowBytes * (png ? 2 : 1) + Math.min(rowBytes, chunkBytes));
  try {
    let row = new Uint8Array(rowBytes);
    let previous = new Uint8Array(png ? rowBytes : 0);
    let offset = 0;
    let filter: number | undefined = png ? undefined : 0;
    let turns = 0;
    for await (const chunk of readBytes(input, signal)) {
      let position = 0;
      while (position < chunk.length) {
        signal?.throwIfAborted();
        if (filter === undefined) filter = chunk[position++]!;
        const count = Math.min(rowBytes - offset, chunk.length - position);
        row.set(chunk.subarray(position, position + count), offset);
        offset += count; position += count;
        if (offset < rowBytes) continue;
        if (png) {
          if (filter > 4) throw new PdfError("E_CAPABILITY", `Invalid PNG row predictor type: ${filter}`);
          unfilterPngRow(row, previous, pixelBytes, filter);
        } else {
          unfilterTiffRows(row, colors, bits, columns);
        }
        for (let i = 0; i < rowBytes; i += chunkBytes) { signal?.throwIfAborted(); yield row.slice(i, i + chunkBytes); }
        if (png) { const reusable = previous; previous = row; row = reusable; }
        offset = 0; filter = png ? undefined : 0;
        if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
  } finally { release?.(); }
}
