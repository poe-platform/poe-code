import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, cosRef, cosStream } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-issue9084.pdf", import.meta.url));

it("paints all three CID soft hyphens identically to ASCII without changing extraction, across render APIs", async () => {
  const doc = PdfDocument.load(input);
  expect(doc.extractText().trim()).toBe("SS\u00ad2541\u00ad03\u00adM");
  const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
  const hyphens = glyphs.filter(glyph => glyph.unicode === "\u00ad");
  expect(hyphens).toHaveLength(3);
  for (const glyph of hyphens) expect(glyph.outline?.segments.length).toBeGreaterThan(0);

  // Object 1 is this fixture's ToUnicode stream; preserve every other resource.
  const cmap = doc.cos.resolve(cosRef(1));
  if (cmap?.kind !== "stream") throw new Error("Expected ToUnicode stream");
  const text = new TextDecoder().decode(doc.cos.decodeStream(cmap));
  expect(text).toContain("<0010> <00AD>");
  doc.cos.setObject(1, cosStream(new TextEncoder().encode(text.replace("<0010> <00AD>", "<0010> <002D>"))));
  const control = doc.save();
  const ascii = PdfDocument.load(control);
  expect(ascii.extractText().trim()).toBe("SS-2541-03-M");
  expect(ascii.getPage(0).evaluateDisplayList().glyphs.map(glyph => [glyph.bbox, glyph.outline]))
    .toEqual(glyphs.map(glyph => [glyph.bbox, glyph.outline]));

  const argv = ["-png", "-scale-to", "200", "-singlefile", "input.pdf", "page"];
  const expected = new Map([["input.pdf", control]]);
  expect(runPdftoppmCliSync(argv, expected).exitCode).toBe(0);
  for (const bytes of [input, control]) {
    for (const run of [runPdftoppmCli, runPdftoppmCliSync]) {
      const files = new Map<string, Uint8Array>([["input.pdf", bytes]]);
      expect((await run(argv, files)).exitCode).toBe(0);
      expect(files.get("page.png")).toEqual(expected.get("page.png"));
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const argumentValues = createCommandArguments(argv);
    const result = await createPdftoppmCommand().execute({
      command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    expect(result.exitCode).toBe(0);
    expect(await readFuseFile(fs, "/page.png")).toEqual(expected.get("page.png"));
  }
});
