import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, renderDisplayListToBitmap } from "../packages/pdf-ast/src/index.js";

// Exercise the producer source without changing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdftotext/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } = await import("../packages/safe-bash-command-pdftotext/src/index.js");

// Helvetica A: 667 units of advance, ascent 718, descent -207 at 12pt.
// The first five controls match recorded Poppler bounds for the signed-scaling fixture.
const controls = [
  { scale: 100, matrix: "1 0 0 1", ctm: "", bounds: [100, 41.384, 108.004, 52.484] },
  { scale: -100, matrix: "1 0 0 1", ctm: "", bounds: [91.996, 41.384, 100, 52.484] },
  { scale: 100, matrix: "-1 0 0 1", ctm: "", bounds: [91.996, 41.384, 100, 52.484] },
  { scale: -100, matrix: "-1 0 0 1", ctm: "", bounds: [100, 41.384, 108.004, 52.484] },
  { scale: 100, matrix: "1 0 0 1", ctm: "-1 0 0 1 200 0 cm", bounds: [91.996, 41.384, 100, 52.484] },
  { scale: -25, matrix: "1 0 0 1", ctm: "", bounds: [97.999, 41.384, 100, 52.484] },
  { scale: -50, matrix: "0 1 -2 0", ctm: "", bounds: [82.768, 50, 104.968, 54.002] },
  { scale: -50, matrix: "0 -1 -1 0", ctm: "", bounds: [91.384, 45.998, 102.484, 50] },
  { scale: -50, matrix: "-2 0 0 3", ctm: "", bounds: [100, 24.152, 108.004, 57.452] },
];

function fixture() {
  const document = PdfDocument.create();
  for (const { scale, matrix, ctm } of controls) {
    const page = document.addPage([200, 100]);
    page.drawText("A", { x: 100, y: 50, size: 12 });
    page.setRawContentStream(`${ctm} BT /F1 12 Tf ${scale} Tz ${matrix} 100 50 Tm (A) Tj ET`);
  }
  return document.save();
}

for (const mode of ["-bbox", "-bbox-layout"]) {
  it(`preserves signed glyph bounds through retained, async and sync ${mode}`, async () => {
    const input = fixture(), original = input.slice();
    const args = [mode, "/input.pdf", "-"];
    const sync = extractPdfToTextBytes(input, [mode]);
    const asyncResult = await runPdftotextCli(args, new Map([["/input.pdf", input]]));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", input);
    const acquired = (["open", "openSnapshot", "create", "createAnonymous"] as const)
      .map(method => vi.spyOn(fs, method));
    const released = vi.spyOn(fs, "release");
    const directories = vi.spyOn(fs, "opendir"), releasedDirectories = vi.spyOn(fs, "releasedir");
    const chunks: Uint8Array[] = [];
    try {
      const command = await createPdftotextCommand().execute({
        command: "pdftotext", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { expect(new TextDecoder().decode(bytes)).toBe(""); } },
      });
      for (const result of [sync, asyncResult, command]) expect(result.exitCode).toBe(0);
      expect(sync.stderr).toBe("");
      expect(asyncResult.stderr).toBe("");
      const expected = controls.map(({ bounds: [xMin, yMin, xMax, yMax] }) =>
        `<word xMin="${xMin!.toFixed(6)}" yMin="${yMin!.toFixed(6)}" xMax="${xMax!.toFixed(6)}" yMax="${yMax!.toFixed(6)}">A</word>`);
      for (const output of [sync.output, asyncResult.output, Buffer.concat(chunks).toString()]) {
        const words = output.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "));
        expect(words).toEqual(expected);
      }
      expect(input).toEqual(original);
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(original);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(released.mock.calls.length).toBe(acquired.reduce((count, spy) => count + spy.mock.calls.length, 0));
      expect(releasedDirectories.mock.calls.length).toBe(directories.mock.calls.length);
    } finally { await fs.destroy(); }
  });
}

it("preserves reflected glyph painting equivalences", () => {
  const document = PdfDocument.load(fixture());
  const pixels = controls.slice(0, 5).map((_, index) =>
    renderDisplayListToBitmap(document.getPage(index).evaluateDisplayList(), { scale: 1 }).data);
  expect(pixels[0]).toEqual(pixels[3]);
  expect(pixels[1]).toEqual(pixels[2]);
  expect(pixels[1]).toEqual(pixels[4]);
  expect(pixels[0]).not.toEqual(pixels[1]);
});
