import { expect, test } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import { PdfDocument } from "../document.js";
import { appendStoredClip } from "../content/stored-clips.js";
import { renderDisplayListToBitmap, renderOperationStreamWindow } from "./raster.js";

test("reuses page-wide stored clips and invalidates recycled descriptors on graphics-state changes", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([32, 24]);
  page.setRawContentStream(new TextEncoder().encode(
    "q 0 0 32 24 re W* n " + "1 1 30 22 re f ".repeat(16) +
    "q 0 0 12 24 re W n 1 0 0 rg 0 0 32 24 re f Q 0 0 1 rg 20 0 12 24 re f Q"
  ));
  const list = page.evaluateDisplayList(), bytes = new Uint8Array(65536);
  let end = 0, reads = 0;
  const storage: PdfPixelStorage = {
    allocate(n) { const at = end; end += n; return at; },
    async write(at, data) { bytes.set(data, at); },
    async read(at, n) { reads++; return bytes.subarray(at, at + n); }
  };
  const first = await appendStoredClip(storage, undefined, list.operations![0]!.value.clipPaths![0]!);
  const changed = await appendStoredClip(storage, first, list.operations![16]!.value.clipPaths![1]!);
  reads = 0;
  const borrowed = { ...first };
  const source = async function* () {
    for (let i = 0; i < list.operations!.length; i++) {
      Object.assign(borrowed, i === 16 ? changed : first);
      const original = list.operations![i]!;
      yield { ...original, value: { ...original.value, clipPaths: undefined, storedClipPaths: borrowed } } as typeof original;
    }
  };
  const expected = renderDisplayListToBitmap(list, { scale: 1, transparent: true });
  expect(await renderOperationStreamWindow(list, source, { x: 0, y: 0, width: 32, height: 24 }, { scale: 1, transparent: true })).toEqual(expected);
  // Three clip states, each reading its vector page and its path(s).
  expect(reads).toBe(7);
});
