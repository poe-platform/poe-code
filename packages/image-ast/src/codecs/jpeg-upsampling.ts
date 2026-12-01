/** libjpeg's fancy reconstruction applies to 2:1 sampling, with edge extension. */
export function jpegRowSampling(xStart: number, xEnd: number, y: number, width: number, height: number, h: number, v: number, maxH: number, maxV: number, fancy: boolean) {
  const scaleX = maxH / h, scaleY = maxV / v;
  const columns = Math.ceil(width / scaleX), rows = Math.ceil(height / scaleY);
  const supported = (scaleX === 1 || scaleX === 2) && (scaleY === 1 || scaleY === 2);
  const horizontal = fancy && supported && scaleX === 2 && columns > 2;
  const vertical = fancy && supported && scaleY === 2 && (scaleX === 1 || horizontal);
  const row = Math.floor(y / scaleY);
  return {
    scaleX, horizontal, vertical, row, verticalBias: y % 2 === 0 ? 1 : 2,
    neighbor: vertical ? Math.max(0, Math.min(rows - 1, row + (y % 2 === 0 ? -1 : 1))) : row,
    start: Math.max(0, Math.floor(xStart / scaleX) - (horizontal ? 1 : 0)),
    end: Math.min(columns, Math.floor((xEnd - 1) / scaleX) + (horizontal ? 2 : 1))
  };
}

/** Integer rounding biases match libjpeg, before YCbCr to RGB conversion. */
export function jpegUpsampleRow(top: Uint8Array, neighbor: Uint8Array, sampling: ReturnType<typeof jpegRowSampling>, xStart: number, xEnd: number): Uint8Array {
  const result = new Uint8Array(xEnd - xStart);
  const { scaleX, horizontal, vertical, start } = sampling;
  for (let x = xStart; x < xEnd; x++) {
    const center = Math.floor(x / scaleX) - start;
    if (horizontal) {
      const adjacent = Math.max(0, Math.min(top.length - 1, center + (x % 2 === 0 ? -1 : 1)));
      result[x - xStart] = vertical
        ? (3 * (3 * top[center]! + neighbor[center]!) + 3 * top[adjacent]! + neighbor[adjacent]! + (x % 2 === 0 ? 8 : 7)) >> 4
        : (3 * top[center]! + top[adjacent]! + (x % 2 === 0 ? 1 : 2)) >> 2;
    } else {
      result[x - xStart] = vertical ? (3 * top[center]! + neighbor[center]! + sampling.verticalBias) >> 2 : top[center]!;
    }
  }
  return result;
}
