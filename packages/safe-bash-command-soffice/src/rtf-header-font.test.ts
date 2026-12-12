import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 controls: implicit headers use
// LiberationSerif; explicit f0/f1 select LiberationSans/LiberationSerif.
// Each header baseline is 47.20pt and each body baseline is 83.25pt.
const cases = [
  {name: "implicit", header: String.raw`{\header\pard HEADER marker\par}`, fonts: ["Times-Roman"]},
  {name: "explicit sans", header: String.raw`{\header\pard\f0 HEADER marker\par}`, fonts: ["LiberationSans"]},
  {name: "explicit serif", header: String.raw`{\header\pard\f1 HEADER marker\par}`, fonts: ["LiberationSerif"]},
  {name: "nested font scope", header: String.raw`{\header\pard HEADER {\f0 mark}er\par}`, fonts: ["Times-Roman", "LiberationSans", "Times-Roman"]},
  {name: "three pages with footer", header: String.raw`{\header\pard HEADER marker\par}{\footer\pard FOOTER marker\par}`, fonts: ["Times-Roman"], third: true},
  {name: "no header", header: "", fonts: []}
];

for (const mode of ["sync", "async", "command", "file"] as const) {
  for (const fixture of cases) it(`isolates the RTF header font from body state (${mode}, ${fixture.name})`, async () => {
    const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}{\f1\froman Times New Roman;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24 ${fixture.header}\pard First page\par\page Second page\par${fixture.third ? String.raw`\page Third page\par` : ""}}`);
    const original = input.slice();
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
    let output: Uint8Array;
    if (mode === "command" || mode === "file") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}}) : await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/output/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, fixture.third ? 3 : 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const body = glyphs.filter(g => Math.abs(792 - g.baselineY - 83.25) < 0.01);
      assert.equal(body.map(g => g.unicode).join(""), ["First page", "Second page", "Third page"][page]);
      assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
      const header = glyphs.filter(g => 792 - g.baselineY < 72);
      assert.equal(header.map(g => g.unicode).join(""), fixture.header ? "HEADER marker" : "");
      assert.ok(header.every(g => Math.abs(792 - g.baselineY - 47.2) < 0.01 && g.fontSize === 12));
      const fonts = header.map(g => g.fontName).filter((font, index, all) => index === 0 || font !== all[index - 1]);
      assert.deepEqual(fonts, fixture.fonts);
    }
  });
}
