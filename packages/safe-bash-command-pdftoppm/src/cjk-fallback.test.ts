import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftoppmCommand } from "./index.js";

async function render(input: Uint8Array, retained: boolean) {
  if (!retained) return PdfDocument.load(input).getPage(0).renderToBitmap({ scale: 1 });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  const argumentValues = createCommandArguments(["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"]);
  let stderr = "";
  const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, fs: fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  expect(result.exitCode, stderr).toBe(0);
  return decodePng(await readFuseFile(fs, "/page.png"));
}

for (const retained of [false, true]) {
  it(`${retained ? "retained command" : "in-memory renderer"} paints horizontal CJK with fill, stroke and fill+stroke`, async () => {
    for (const mode of [0, 1, 2]) {
      const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: cosDict({ Type: cosName("Font"),
        Subtype: cosName("Type0"), BaseFont: cosName("UnembeddedJapanese"), Encoding: cosName("UniJIS-UTF16-H"),
        DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType0"), DW: cosNumber(1000),
          CIDSystemInfo: cosDict({ Registry: cosName("Adobe"), Ordering: cosName("Japan1"), Supplement: cosNumber(6) }) })]) }) }) }));
      page.setRawContentStream(`1 0 0 rg 0 0 1 RG 1 w BT /F 50 Tf ${mode} Tr 10 25 Td <304265E5672C> Tj ET`);
      const bitmap = await render(doc.save(), retained);
      for (let glyph = 0; glyph < 3; glyph++) {
        let red = 0, blue = 0;
        for (let y = 15; y < 85; y++) for (let x = 10 + glyph * 50; x < 60 + glyph * 50; x++) {
          const i = (y * bitmap.width + x) * 4;
          if (bitmap.data[i]! > 180 && bitmap.data[i + 1]! < 100 && bitmap.data[i + 2]! < 100) red++;
          if (bitmap.data[i]! < 100 && bitmap.data[i + 1]! < 100 && bitmap.data[i + 2]! > 180) blue++;
        }
        expect(red > 50, `glyph ${glyph}, mode ${mode}: fill`).toBe(mode !== 1);
        expect(blue > 50, `glyph ${glyph}, mode ${mode}: stroke`).toBe(mode !== 0);
      }
    }
  });

  it(`${retained ? "retained command" : "in-memory renderer"} preserves all four Japanese columns and captions`, async () => {
    const input = readFileSync(new URL("../../pdf-ast/src/fixtures/vertical-cid.pdf", import.meta.url));
    // Use larger pattern cells so the unit check does not replay thousands of
    // background tiles. The unmodified fixture is also checked visually.
    const doc = PdfDocument.load(input), page = doc.getPage(0);
    const resources = doc.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
    const patterns = doc.cos.resolveDict(dictGet(resources, "Pattern"))!;
    for (const name of ["P1", "P2"]) {
      const pattern = doc.cos.resolve(dictGet(patterns, name))!;
      if (pattern.kind !== "stream") throw new Error("Expected tiling pattern");
      dictSet(pattern.dict, "Matrix", cosArray([8, 0, 0, 8, 0, 0].map(value => cosNumber(value))));
    }
    const bitmap = await render(doc.save(), retained);
    expect([bitmap.width, bitmap.height]).toEqual([400, 380]);
    // DW controls the vertical origin's x displacement, not the downward advance.
    for (const left of [25, 120, 215, 310]) {
      for (let row = 0; row < 5; row++) {
        let ink = 0;
        for (let y = 15 + row * 60; y < 75 + row * 60; y++) for (let x = left; x < left + 60; x++) {
          const i = (y * bitmap.width + x) * 4;
          if (bitmap.data[i + 1]! < 150) ink++;
        }
        expect(ink, `column ${left}, row ${row}`).toBeGreaterThan(20);
      }
    }
    // The pale striped background remains, with black Latin captions beneath it.
    expect(Array.from(bitmap.data.slice(0, 4))).toEqual([255, 204, 204, 255]);
    for (const left of [35, 130, 225, 320]) {
      let ink = 0;
      for (let y = 350; y < 365; y++) for (let x = left; x < left + 50; x++) {
        const i = (y * bitmap.width + x) * 4;
        if (bitmap.data[i]! < 100 && bitmap.data[i + 1]! < 100 && bitmap.data[i + 2]! < 100) ink++;
      }
      expect(ink).toBeGreaterThan(10);
    }
  });
}
