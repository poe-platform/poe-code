import { PdfError } from "../errors.js";
import { finishSplashAverage, splashImageRange } from "./image-sampling.js";

/** The rasterizer's exact whole-pixel area groups, accumulated a row at a time. */
export async function* reduceSplashImageRows(rows: AsyncIterable<Uint8Array>, width: number, height: number,
  targetWidth: number, targetHeight: number, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const sums = new Float64Array(targetWidth * 4), sample = new Float64Array(4);
  let y = 0, targetY = 0, work = 0;
  for await (const row of rows) {
    signal?.throwIfAborted();
    if (row.length !== width * 4 || y >= height) throw new PdfError("E_PARSE", "Excess retained image rows");
    for (let x = 0; x < targetWidth; x++) {
      const [start, end] = splashImageRange(x, width, targetWidth);
      for (let sourceX = start; sourceX < end; sourceX++) {
        for (let c = 0; c < 4; c++) sums[x * 4 + c] = sums[x * 4 + c]! + row[sourceX * 4 + c]!;
        if (++work % 16384 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
      }
    }
    const [startY, endY] = splashImageRange(targetY, height, targetHeight);
    if (++y === endY) {
      const output = new Uint8Array(targetWidth * 4);
      for (let x = 0; x < targetWidth; x++) {
        const [startX, endX] = splashImageRange(x, width, targetWidth);
        sample.set(sums.subarray(x * 4, x * 4 + 4));
        finishSplashAverage(sample, (endX - startX) * (endY - startY));
        output.set(sample, x * 4);
      }
      sums.fill(0); targetY++;
      yield output;
    }
  }
  if (y !== height || targetY !== targetHeight) throw new PdfError("E_PARSE", "Incomplete retained image rows");
}
