import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/odt-text-frames/reference.json" with {type: "json"};

// Original ODT PDFs recorded with @matbee/libreoffice-converter 2.7.2.
// Frame text has its own paragraph flow; inline frames also reserve body space.
for (const sample of samples) it(`lays out Writer text frames: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-text-frames/${sample.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.length, sample.spans.reduce((sum, span) => sum + span.text.length, 0));
    for (const span of sample.spans) {
      const line = glyphs.filter(g => Math.abs(792 - g.baselineY - span.y) < 0.15 && g.fontSize === span.size);
      const text = line.map(g => g.unicode).join("");
      const start = text.indexOf(span.text);
      assert.ok(start >= 0, `${span.text} at baseline ${span.y}; got ${text}`);
      assert.equal(text.indexOf(span.text, start + 1), -1, "frame contents painted once");
      assert.ok(Math.abs(line[start]!.matrix[4] - span.x) < 0.25, `${span.text} x=${line[start]!.matrix[4]}, expected ${span.x}`);
      for (const glyph of line.slice(start, start + span.text.length)) {
        assert.ok(["Helvetica", "LiberationSans"].includes(glyph.fontName));
        assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)), [span.color >> 16, span.color >> 8 & 255, span.color & 255]);
      }
    }
  } finally {await fs.destroy();}
});

for (const failure of ["limit", "cancel"] as const) it(`keeps Writer frame output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-text-frames/odt-text-frames-inline-double.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: {...fs, async read(...args) {
        const bytes = await fs.read(...args);
        if (failure === "cancel") controller.abort(new Error("cancel text frame"));
        return bytes;
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
