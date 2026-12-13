import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0: implicit stories use regular
// LiberationSerif even with a bold body; explicit story b uses LiberationSerif-Bold.
const cases = [
  {name: "implicit", bodyBold: true, story: "marker", fonts: ["Times-Roman"]},
  {name: "explicit", bodyBold: true, story: String.raw`\b marker`, fonts: ["Times-Bold"]},
  {name: "regular body control", bodyBold: false, story: "marker", fonts: ["Times-Roman"]},
  {name: "nested bold scope", bodyBold: true, story: String.raw`ma{\b rk}er`, fonts: ["Times-Roman", "Times-Bold", "Times-Roman"]}
];

// Both renderers cover every case; adapters retain nested header/footer scopes.
for (const mode of ["sync", "async", "command", "file"] as const) {
  for (const kind of ["header", "footer"] as const) {
    for (const fixture of cases.filter(fixture => mode === "command" || mode === "sync" || fixture.name.startsWith("nested"))) it(`isolates RTF ${kind} bold from body state (${mode}, ${fixture.name})`, async () => {
      const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24${fixture.bodyBold ? String.raw`\b` : ""} {${kind === "header" ? String.raw`\header` : String.raw`\footer`}\pard ${fixture.story}\par}\pard First page\par\page Second page\par}`);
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
      assert.equal(pdf.pageCount, 2);
      for (const [page, text] of ["First page", "Second page"].entries()) {
        const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
        const body = glyphs.filter(g => Math.abs(792 - g.baselineY - 83.25) < 0.01);
        assert.equal(body.map(g => g.unicode).join(""), text);
        assert.ok(body.every(g => g.fontName === (fixture.bodyBold ? "LiberationSans-Bold" : "LiberationSans") && g.fontSize === 12));
        const story = glyphs.filter(g => kind === "header" ? 792 - g.baselineY < 72 : 792 - g.baselineY > 720);
        assert.equal(story.map(g => g.unicode).join(""), "marker");
        assert.ok(story.every(g => g.fontSize === 12));
        const fonts = story.map(g => g.fontName).filter((font, index, all) => index === 0 || font !== all[index - 1]);
        assert.deepEqual(fonts, fixture.fonts);
      }
    });
  }
}
