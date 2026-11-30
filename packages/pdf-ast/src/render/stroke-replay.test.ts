import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import type { PdfDisplayList, PdfPathSegment } from "../ast.js";
import { renderDisplayListToBitmap, renderDisplayListWindowSteps, renderOperationStreamWindow } from "./raster.js";
import * as stroke from "./stroke.js";

afterEach(() => vi.restoreAllMocks());

function scene(): PdfDisplayList {
  const segments: PdfPathSegment[] = Array.from({ length: 80 }, (_, index) => ({
    kind: index ? "line" : "move", x: 10 + 7 * Math.cos(index * Math.PI / 40), y: 10 + 7 * Math.sin(index * Math.PI / 40)
  }));
  segments.push({ kind: "close" });
  const path = { segments, strokeWidth: 1.25, strokeColor: { r: 0.1, g: 0.3, b: 0.8 } };
  return { pageIndex: 0, width: 20, height: 20, rotation: 0, glyphs: [], images: [], annotations: [], paths: [path], operations: [{ kind: "path", value: path }] };
}

test.each([false, true])("generates a bounded complex stroke once per paint (streamed=%s)", async streamed => {
  const outline = vi.spyOn(stroke, "strokeOutlinePoints"), list = scene();
  const bitmap = streamed
    ? await renderOperationStreamWindow(list, async function* () { yield* list.operations!; }, { x: 0, y: 0, width: 20, height: 20 }, { scale: 1 })
    : renderDisplayListToBitmap(list, { scale: 1 });
  // Pixel digest captured before caching these formerly replayed outlines.
  expect(createHash("sha256").update(bitmap.data).digest("hex")).toBe("2e84b194bcc4d08b681084620833044a6a403dfc86a631e180ca5ba7c7ebe6fb");
  expect(outline).toHaveBeenCalledTimes(1);
});

test.each([false, true])("skips clipped off-window strokes before rasterizing their mask (filled=%s)", filled => {
  const list = scene();
  let clipReads = 0;
  const path = { ...list.paths[0]!,
    segments: [{ kind: "rect" as const, x: 100, y: 100, width: 10, height: 10 }],
    ...(filled ? { fillColor: { r: 1, g: 0, b: 0 } } : {}),
    clipPaths: [[{ kind: "rect" as const, get x() { clipReads++; return 0; }, y: 0, width: 20, height: 20 }]]
  };
  const bitmap = renderDisplayListToBitmap({ ...list, paths: [path], operations: [{ kind: "path", value: path }] }, { scale: 1 });
  expect(bitmap.data.every(value => value === 255)).toBe(true);
  expect(clipReads).toBe(0);
});

test("keeps strokes whose outlines or thin-line alignment reach the window", () => {
  const list = scene();
  for (const [x, strokeWidth, column] of [[22, 10, 19], [-0.25, 0.1, 0]] as const) {
    const path = { segments: [{ kind: "move" as const, x, y: 0 }, { kind: "line" as const, x, y: 20 }],
      strokeWidth, strokeColor: { r: 0, g: 0, b: 1 } };
    const bitmap = renderDisplayListToBitmap({ ...list, paths: [path], operations: [{ kind: "path", value: path }] }, { scale: 1, thinLineMode: "none" });
    expect(Array.from(bitmap.data.subarray((10 * 20 + column) * 4, (10 * 20 + column + 1) * 4))).toEqual([0, 0, 255, 255]);
  }
});

test("yields while building the bounded stroke cache", () => {
  const original = stroke.strokeOutlinePoints;
  let finished = false;
  vi.spyOn(stroke, "strokeOutlinePoints").mockImplementation(function* (...args) {
    yield* original(...args);
    finished = true;
  });
  const work = renderDisplayListWindowSteps(scene(), { x: 0, y: 0, width: 20, height: 20 }, { scale: 1 });
  try {
    expect(work.next().done).toBe(false);
    expect(finished).toBe(false);
  } finally { work.return(undefined as never); }
});
