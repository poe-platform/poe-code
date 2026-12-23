import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const mode of ["sync", "async", "command", "file"] as const) {
  for (const font of ["", String.raw`\f0`, String.raw`\f1`])
  for (const distance of [undefined, 720, 360]) it(`repeats the RTF footer without moving body text (${mode}, ${distance}, ${font || "implicit font"})`, async () => {
    const footer = distance === undefined ? "" : String.raw`\footery${distance}{\footer\pard${font}\fs24 FOOTER {\b\i\cf1\ul\strike marker}\par}`;
    const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}}{\colortbl;\red255;}\margl1440\margr1440\margt1440\margb1440\f0\fs24${footer}${distance === undefined ? " " : ""}First page\page Second page\par}`);
    const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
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
    for (const [page, expected] of ["First page", "Second page"].entries()) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const body = glyphs.filter(g => Math.abs(792 - g.baselineY - 83.25) < 0.01);
      assert.equal(body.map(g => g.unicode).join(""), expected);
      assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
      const story = glyphs.filter(g => Math.abs(792 - g.baselineY - 83.25) >= 0.01);
      assert.equal(story.map(g => g.unicode).join(""), distance === undefined ? "" : "FOOTER marker");
      if (distance !== undefined) {
        assert.ok(story.every(g => Math.abs(792 - g.baselineY - (792 - distance / 20 - 2.6)) <= 0.051));
        assert.ok(story.slice(0, 7).every(g => g.fontName === (font === String.raw`\f0` ? "LiberationSans" : font ? "LiberationSerif" : "Times-Roman")));
        assert.ok(story.slice(7).every(g => g.fontName === (font === String.raw`\f0` ? "LiberationSans-BoldItalic" : font ? "LiberationSerif-BoldItalic" : "Times-BoldItalic") && g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
        assert.equal(pdf.getPage(page).evaluateDisplayList().paths.filter(path => path.strokeColor).length, 2);
      }
    }
  });
}

it("keeps default footers separate across retained inputs and automatic pages", async () => {
  const fs = createMemoryFuseFileSystem();
  const one = new TextEncoder().encode(String.raw`{\rtf1{\footer FOOTER\par}` + String.raw`Body\par `.repeat(70) + "}");
  const two = new TextEncoder().encode(String.raw`{\rtf1 Other\par}`);
  await writeFuseFile(fs, "/one.rtf", one);
  await writeFuseFile(fs, "/two.rtf", two);
  const result = await runSofficeFileCli(["--convert-to", "pdf", "/one.rtf", "/two.rtf", "/one.rtf"], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/one.pdf"));
  assert.ok(pdf.pageCount > 1);
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    assert.equal(glyphs.filter(g => 792 - g.baselineY > 730).map(g => g.unicode).join(""), "FOOTER");
  }
  const other = PdfDocument.load(await readFuseFile(fs, "/two.pdf"));
  assert.equal(other.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Other");
  assert.deepEqual(await readFuseFile(fs, "/one.rtf"), one);
  assert.deepEqual(await readFuseFile(fs, "/two.rtf"), two);
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps RTF footer source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(String.raw`{\rtf1{\footer FOOTER\par}Body\page Second}`), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), reason = new Error("cancel RTF footer conversion");
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
