import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/docx-text-frame-placement/recorded.json" with {type: "json"};

for (const sample of recorded.cases)
for (const route of ["retained", "sync"] as const)
it(`places DOCX text frames and body text: ${sample.input} (${route})`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-text-frame-placement/${sample.input}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  for (const span of sample.spans) {
    const start = text.indexOf(span.text);
    assert.ok(start >= 0, `${span.text}: ${text}`);
    assert.equal(text.indexOf(span.text, start + 1), -1, span.text);
    const glyph = glyphs[start]!;
    assert.ok(Math.abs(glyph.matrix[4] - span.x) < 0.12, `${span.text} x: ${glyph.matrix[4]} != ${span.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - span.y) < 0.12, `${span.text} y: ${792 - glyph.baselineY} != ${span.y}`);
    assert.equal(glyph.fontSize, span.size);
    assert.equal(glyph.fontName.split("+").at(-1), span.font);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), [span.color >> 16, span.color >> 8 & 255, span.color & 255]);
  }
  assert.equal(createHash("sha256").update(files.get("/input.docx")!).digest("hex"), sample.sha256);
});

for (const failure of [undefined, "input limit", "output limit", "cancel"])
it(`publishes inline DOCX frame text atomically (${failure ?? "command"})`, async () => {
  const input = await readFile(new URL("./fixtures/docx-text-frame-placement/odt-text-frames-inline-double.docx", import.meta.url));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") controller.abort(new Error("cancel frame conversion"));
    const limits = failure === "input limit" ? {maxInputBytes: 8} : failure === "output limit" ? {maxOutputBytes: 8} : {};
    const execute = async () => createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure) {
      await assert.rejects(execute);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } else {
      assert.equal((await execute()).exitCode, 0);
      const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
      const text = glyphs.map(glyph => glyph.unicode).join("");
      assert.equal(text.split("BOX FIRST").length, 2);
      assert.ok(Math.abs(glyphs[text.indexOf("BOX FIRST")]!.matrix[4] - 133.1) < 0.12);
    }
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["retained", "sync"] as const)
it(`retains unanchored VML text without inventing page coordinates (${route})`, async () => {
  const input = await readFile(new URL("./fixtures/docx-hyperlink-bold/textbox-control.docx", import.meta.url));
  const files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before Alpha Beta After");
  assert.deepEqual(display.glyphs[0]!.matrix, [1, 0, 0, 1, 72.1, route === "sync" ? 696.1 : 708.75]);
  // Retained nested runs use the recorded native hyperlink bold inheritance.
  assert.equal(display.glyphs[7]!.fontName, route === "retained" ? "LiberationSans-Bold" : "LiberationSans");
  assert.deepEqual(display.annotations.map(link => link.uri), ["https://example.org/help?a=1&b=2"]);
  assert.deepEqual(files.get("/input.docx"), input);
});
