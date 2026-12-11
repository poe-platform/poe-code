import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, source, runs] of [
    ["scoped italic", String.raw`{\rtf1 Plain {\i Italic} Plain}`, [["Plain ", 12, "Helvetica"], ["Italic", 12, "Helvetica-Oblique"], [" Plain", 12, "Helvetica"]]],
    ["nested groups and i0", String.raw`{\rtf1\i A{\i0 B{\i C}D}E\i0 F}`, [["A", 12, "Helvetica-Oblique"], ["B", 12, "Helvetica"], ["C", 12, "Helvetica-Oblique"], ["D", 12, "Helvetica"], ["E", 12, "Helvetica-Oblique"], ["F", 12, "Helvetica"]]],
    ["bold, size and plain reset", String.raw`{\rtf1\b\fs30 A\i B{\plain C}D\i0 E\plain F}`, [["A", 15, "Helvetica-Bold"], ["B", 15, "Helvetica-BoldOblique"], ["C", 12, "Helvetica"], ["D", 15, "Helvetica-BoldOblique"], ["E", 15, "Helvetica-Bold"], ["F", 12, "Helvetica"]]],
    ["escaped text and hidden state", String.raw`{\rtf1{\*\unknown\i Hidden}A{\i \'e9\{\}\\}B}`, [["A", 12, "Helvetica"], ["é{}\\", 12, "Helvetica-Oblique"], ["B", 12, "Helvetica"]]]
  ] as const) it(`preserves RTF ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(source), original = input.slice();
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.fontName]),
      runs.flatMap(([text, size, font]) => [...text].map(char => [char, size, font])));
  });
}
