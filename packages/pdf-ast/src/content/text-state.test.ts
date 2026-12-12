import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, dictSet, type PdfPaintOperation } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap, renderOperationStreamWindow } from "../render/raster.js";

const fixture = new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-simpletype3font.pdf", import.meta.url)));

async function evaluate(bytes: Uint8Array, retained: boolean) {
  if (!retained) return PdfDocument.load(bytes).getPage(0).evaluateDisplayList().operations!;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs: fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input.pdf", { chunkBytes: 32 });
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const page = (await document.pages().next()).value!;
    const operations: PdfPaintOperation[] = [];
    for await (const event of page.evaluateSteps(storage, { chunkBytes: 32 })) {
      if (!event.captured) operations.push(event.operation);
    }
    return operations;
  } finally {
    await document.close();
    await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
}

for (const retained of [false, true]) {
  it.each([
    ["untransformed", "", "1 0 0 1 10 400", 100, 2.1312, [10, 400]],
    ["rotated and scaled CTM", "0 2 -3 0 25 40 cm", "1 0 0 1 10 100", 125, 5.328, [-275, 60]],
    ["rotated text and scaled CTM", "2 0 0 0.5 25 40 cm", "0 3 -2 0 10 100", 80, 2.55744, [45, 90]],
  ] as const)(`keeps %s glyph advances independent of text rise (retained=${retained})`, async (name, ctm, matrix, scale, width, origin) => {
    const document = PdfDocument.create(), page = document.addPage();
    page.drawText("r", { x: 10, y: 400 });
    for (const rise of [0, 4.45, -4.45]) {
      page.setRawContentStream(`${ctm} BT /F1 6.4 Tf ${scale} Tz 2 Tc ${rise} Ts ${matrix} Tm (rr) Tj ET`);
      const glyphs = (await evaluate(document.save(), retained)).filter(op => op.kind === "glyph").map(op => op.value);
      expect(glyphs.map(glyph => glyph.unicode)).toEqual(["r", "r"]);
      // Helvetica's r advances 333/1000 em; character spacing is excluded.
      for (const glyph of glyphs) expect(glyph.advanceWidth).toBeCloseTo(width, 10);
      expect(glyphs[0]!.matrix.slice(4)).toEqual(origin);
      if (name === "untransformed") expect(glyphs[0]!.baselineY).toBeCloseTo(400 + rise, 10);
      const distance = Math.hypot(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4], glyphs[1]!.matrix[5] - glyphs[0]!.matrix[5]);
      expect(distance).toBeCloseTo(width * (2.1312 + 2) / 2.1312, 10);
    }
  });

  it.each(["(a) '", '0 0 (a) "', "T* (a) Tj"])(`uses PDF leading defaults and preserves explicit leading for %s (retained=${retained})`, async show => {
    const document = PdfDocument.create(), page = document.addPage();
    page.drawText("a", { x: 10, y: 400 });
    for (const [state, y] of [["", 400], ["0 TL", 400], ["14 TL", 386], ["0 -14 TD", 372]] as const) {
      page.setRawContentStream(`BT /F1 12 Tf 10 400 Td ${state} ${show} ET`);
      const operations = await evaluate(document.save(), retained);
      const glyphs = operations.filter(op => op.kind === "glyph");
      expect(glyphs).toHaveLength(1);
      expect(glyphs[0]!.value.baselineY).toBe(y);
    }
  });

  it(`renders the original pre-BT Type3 selection like its inside-BT control (retained=${retained})`, async () => {
    const control = PdfDocument.load(fixture);
    control.getPage(0).setRawContentStream("BT /F0 12 Tf 100 700 Td (ababab) Tj ET");
    const crop = { x: 96, y: 78, width: 80, height: 20 };
    const expected = renderDisplayListToBitmap(control.getPage(0).evaluateDisplayList(), { scale: 1, cropRect: crop });
    for (const bytes of [fixture, control.save()]) {
      const operations = await evaluate(bytes, retained);
      const actual = await renderOperationStreamWindow({ width: 612, height: 792 }, async function* () {
        yield* operations;
      }, crop, { scale: 1 });
      // Each CharProc paints one shape, at 12-point advances rather than fallback letter widths.
      expect(operations.filter(op => op.kind === "path")).toHaveLength(6);
      expect(actual).toEqual(expected);
      for (const x of [6, 18, 30, 42, 54, 66]) {
        expect(Array.from(actual.data.slice((12 * 80 + x) * 4, (12 * 80 + x) * 4 + 4))).toEqual([0, 0, 0, 255]);
      }
      // Top-left of the first triangle is outside the triangle, but inside a square's bounds.
      expect(Array.from(actual.data.slice((6 * 80 + 17) * 4, (6 * 80 + 17) * 4 + 4))).toEqual([255, 255, 255, 255]);
    }
  });

  it.each([
    ["Tf", "/F0 12 Tf", "/F0 24 Tf"],
    ["Tc", "2 Tc", "4 Tc"],
    ["Tw", "3 Tw", "7 Tw"],
    ["Tz", "80 Tz", "120 Tz"],
    ["TL", "15 TL", "25 TL"],
    ["Tr", "1 Tr", "3 Tr"],
    ["Ts", "2 Ts", "5 Ts"],
  ])(`preserves %s outside BT, across text objects and q/Q (retained=${retained})`, async (_operator, outer, inner) => {
    const document = PdfDocument.load(fixture), page = document.getPage(0);
    const show = "100 700 Td (a a) Tj T* (b) Tj";
    page.setRawContentStream(`BT /F0 12 Tf ${outer} ${show} ET q BT ${inner} ${show} ET Q BT ${show} ET`);
    const expected = page.evaluateDisplayList().operations;
    page.setRawContentStream(`BT /F0 12 Tf ET ${outer} BT ${show} ET q ${inner} BT ${show} ET Q BT ${show} ET`);
    expect(await evaluate(document.save(), retained)).toEqual(expected);
  });

  it(`restores font selection and clears an ExtGState font override (retained=${retained})`, async () => {
    const document = PdfDocument.load(fixture), page = document.getPage(0);
    dictSet(page.getResourcesDict(), "ExtGState", cosDict({ G: cosDict({
      Font: cosArray([document.cos.allocateObject(cosDict({
        Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier"),
      })), cosNumber(20)]),
    }) }));
    page.setRawContentStream("/G gs BT /F0 12 Tf 100 700 Td (a) Tj ET q BT /F0 24 Tf 120 700 Td (b) Tj ET Q BT 140 700 Td (a) Tj ET");
    const expected = page.evaluateDisplayList().operations;
    page.setRawContentStream("/G gs /F0 12 Tf BT 100 700 Td (a) Tj ET q /F0 24 Tf BT 120 700 Td (b) Tj ET Q BT 140 700 Td (a) Tj ET");
    expect(await evaluate(document.save(), retained)).toEqual(expected);
  });
}
