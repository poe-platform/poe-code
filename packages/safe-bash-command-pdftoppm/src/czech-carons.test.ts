import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, cosStream, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfbox-solidconvertor.pdf", import.meta.url));

it("supplies outlines for Czech letters in the original font samples while keeping spaces blank", () => {
  const glyphs = PdfDocument.load(input).getPage(0).evaluateDisplayList().glyphs;
  for (const letter of "čěřšžá") {
    const matches = glyphs.filter(glyph => glyph.unicode === letter);
    expect(matches.length).toBeGreaterThanOrEqual(7);
    for (const glyph of matches) expect(glyph.outline?.segments.length).toBeGreaterThan(0);
  }
  for (const glyph of glyphs.filter(glyph => glyph.unicode === " ")) expect(glyph.outline?.segments).toEqual([]);
});

it.each([72, 144])("paints all six reduced Czech glyphs at %i DPI across command and SDK routes", async dpi => {
  const doc = PdfDocument.load(input);
  doc.cos.setObject(7, cosStream(new TextEncoder().encode("BT /F2 32 Tf 72 650 Td <939697949899> Tj ET")));
  const reduced = doc.save();
  const page = PdfDocument.load(reduced);
  expect(page.extractText().trim()).toBe("čěřšžá");
  const glyphs = page.getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs).toHaveLength(6);
  // Advances come from the original PDF's Widths, not the composed outlines.
  for (const [i, width] of [16, 17.792, 10.656, 16, 16, 17.792].entries()) {
    expect(glyphs[i]!.advanceWidth).toBeCloseTo(width, 6);
  }
  const argv = ["-png", "-r", String(dpi), "-singlefile", "/input.pdf", "/page"];
  let expected: Uint8Array | undefined;
  for (const run of [runPdftoppmCliSync, runPdftoppmCli]) {
    const files = new Map([["/input.pdf", reduced]]);
    expect((await run(argv, files)).exitCode).toBe(0);
    const png = files.get("/page.png")!;
    if (expected) expect(png).toEqual(expected);
    expected = png;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", reduced);
  const argumentValues = createCommandArguments(argv);
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  expect(result.exitCode).toBe(0);
  expect(await readFuseFile(fs, "/page.png")).toEqual(expected);
  const image = decodePng(expected!);
  const scale = dpi / 72;
  for (let i = 0; i < glyphs.length; i++) {
    const left = glyphs[i]!.bbox[0], right = glyphs[i + 1]?.bbox[0] ?? 170;
    let ink = 0, accentInk = 0;
    for (let y = 110 * scale; y < 142 * scale; y++) {
      for (let x = Math.ceil(left * scale); x < Math.floor(right * scale); x++) {
        if (image.data[(y * image.width + x) * 4]! < 128) {
          ink++;
          if (y < 122 * scale) accentInk++;
        }
      }
    }
    expect(ink, `visible ${glyphs[i]!.unicode}`).toBeGreaterThan(20 * scale * scale);
    expect(accentInk, `accent on ${glyphs[i]!.unicode}`).toBeGreaterThan(2 * scale * scale);
  }
});
