import { yuv420pToRgba, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";

// SD SMPTE levels in limited-range BT.601 YUV, including the below-black PLUGE pulse.
const top = [[180, 128, 128], [162, 44, 142], [131, 156, 44], [112, 72, 58], [84, 184, 198], [65, 100, 212], [35, 212, 114]];
const middle = [top[6]!, [19, 128, 128], top[4]!, [19, 128, 128], top[2]!, [19, 128, 128], top[0]!];
const lower = [[57, 156, 97], [235, 128, 128], [44, 171, 147], [16, 128, 128], [7, 128, 128], [16, 128, 128], [24, 128, 128], [16, 128, 128]];

export function* renderSmptebars(width: number, height: number, budget: MediaBudgetTracker, sourceFormat: string | undefined): Generator<void, Pick<MediaVideoFrame, "data" | "native">> {
  const chromaShift = sourceFormat === "yuv444p" || sourceFormat === "pix_fmts=yuv444p" ? 0 : 1;
  const chromaGrid = 1 << chromaShift;
  const lumaSize = width * height;
  const chromaWidth = Math.ceil(width / chromaGrid);
  const chromaSize = chromaWidth * Math.ceil(height / chromaGrid);
  budget.allocateMemory(lumaSize * 5 + chromaSize * 2);
  const pixels = new Uint8Array(lumaSize + chromaSize * 2);
  // Align patch dimensions to the negotiated source's chroma grid.
  const align = (value: number) => Math.ceil(Math.floor(value) / chromaGrid) * chromaGrid;
  const barWidth = align((width + 6) / 7);
  const topHeight = align(height * 2 / 3);
  const middleHeight = align(Math.floor(height * 3 / 4) - topHeight);
  const patchWidth = align(barWidth * 5 / 4);
  const pulseWidth = align(barWidth / 3);

  function* draw(color: number[], x: number, y: number, w: number, h: number): Generator<void> {
    x = Math.min(x, width - 1);
    y = Math.min(y, height - 1);
    w = Math.max(0, Math.min(w, width - x));
    h = Math.max(0, Math.min(h, height - y));
    for (let plane = 0; plane < 3; plane++) {
      const stride = plane === 0 ? width : chromaWidth;
      const offset = plane === 0 ? 0 : lumaSize + (plane - 1) * chromaSize;
      const px = plane === 0 ? x : Math.floor(x / chromaGrid);
      const py = plane === 0 ? y : Math.floor(y / chromaGrid);
      const pw = plane === 0 ? w : Math.ceil(w / chromaGrid);
      const ph = plane === 0 ? h : Math.ceil(h / chromaGrid);
      for (let row = 0; row < ph; row++) {
        if (row % 16 === 0) yield;
        const start = offset + (py + row) * stride + px;
        pixels.fill(color[plane]!, start, start + pw);
      }
    }
  }

  for (let bar = 0; bar < 7; bar++) {
    yield* draw(top[bar]!, bar * barWidth, 0, barWidth, topHeight);
    yield* draw(middle[bar]!, bar * barWidth, topHeight, barWidth, middleHeight);
  }
  let x = 0;
  for (let patch = 0; patch < lower.length; patch++) {
    const w = patch < 3 ? patchWidth : patch === 3 ? barWidth * 5 - x : patch < 7 ? pulseWidth : width - x;
    yield* draw(lower[patch]!, x, topHeight + middleHeight, w, height - topHeight - middleHeight);
    x += w;
  }
  budget.checkCpu();
  const data = yuv420pToRgba(pixels.subarray(0, lumaSize), pixels.subarray(lumaSize, lumaSize + chromaSize),
    pixels.subarray(lumaSize + chromaSize), width, height, chromaShift, chromaShift);
  return { data, native: { rgba: data, pixels, width, height, format: chromaShift === 0 ? 5 : 0, colorspace: 5, fullRange: 0 } };
}
