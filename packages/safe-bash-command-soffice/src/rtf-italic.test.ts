import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, source, runs] of [
    ["scoped italic", String.raw`{\rtf1 Plain {\i Italic} Plain}`, [["Plain ", 12, "LiberationSerif"], ["Italic", 12, "LiberationSerif-Italic"], [" Plain", 12, "LiberationSerif"]]],
    ["nested groups and i0", String.raw`{\rtf1\i A{\i0 B{\i C}D}E\i0 F}`, [["A", 12, "LiberationSerif-Italic"], ["B", 12, "LiberationSerif"], ["C", 12, "LiberationSerif-Italic"], ["D", 12, "LiberationSerif"], ["E", 12, "LiberationSerif-Italic"], ["F", 12, "LiberationSerif"]]],
    ["bold, size and plain reset", String.raw`{\rtf1\b\fs30 A\i B{\plain C}D\i0 E\plain F}`, [["A", 15, "LiberationSerif-Bold"], ["B", 15, "LiberationSerif-BoldItalic"], ["C", 12, "LiberationSerif"], ["D", 15, "LiberationSerif-BoldItalic"], ["E", 15, "LiberationSerif-Bold"], ["F", 12, "LiberationSerif"]]],
    ["escaped text and hidden state", String.raw`{\rtf1{\*\unknown\i Hidden}A{\i \'e9\{\}\\}B}`, [["A", 12, "LiberationSerif"], ["é{}\\", 12, "LiberationSerif-Italic"], ["B", 12, "LiberationSerif"]]]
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
