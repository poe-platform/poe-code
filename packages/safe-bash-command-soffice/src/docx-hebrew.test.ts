import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-hebrew/metrics.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8.0, @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Compare painted glyphs,
// not the reference PDF's extraction order or synthesized spaces.
for (const route of ["command", "file", "async", "sync"] as const) for (const direction of ["ltr", "rtl"]) for (const kind of ["latin", "only", "mixed", "wrap"])
test(`Hebrew body uses the bidi font path: ${direction} ${kind} (${route})`, async () => {
  const name = `hebrew-admission-${direction}-${kind}`;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-hebrew/${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = name.endsWith("latin") ? "ABC DEF" : name.endsWith("mixed") ? "ABC אבג DEF" : name.endsWith("wrap") ? "אבג דהו ".repeat(40) : "אבג דהו";
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), text.split(" ").join(""), "authored logical Unicode");
    const actual = glyphs.filter(g => g.unicode.trim()).sort((a,b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    const sample = measurements.find(sample => sample.name === name)!;
    const expected = [...sample.glyphs].sort((a,b) => b.y - a.y || a.x - b.x);
    assert.deepEqual(actual.map(g => g.unicode), expected.map(g => g.text), "WASM visual order and wrapped lines");
    for (let i = 0; i < actual.length; i++) {
      const a = actual[i]!, e = expected[i]!;
      assert.ok(Math.abs(a.matrix[4] - e.x) < 1, `x ${i}: ${a.matrix[4]} vs ${e.x}`);
      assert.ok(Math.abs(a.baselineY - e.y) < 1, `y ${i}: ${a.baselineY} vs ${e.y}`);
      assert.equal(a.fontSize, e.size, "painted font size");
      assert.ok(Math.abs(a.advanceWidth - e.width) < 0.02, "glyph advance");
      if ("אבגדהו".includes(a.unicode)) {
        assert.ok(a.fontName.includes("DejaVuSans"));
        assert.ok(a.outline, "Hebrew glyph outline exists");
      }
    }
  } finally {await fs.destroy();}
});

for (const failure of ["paragraph limit", "output limit", "cancelled", "unsupported glyph"])
test(`Hebrew routing preserves source and previous output on ${failure}`, async () => {
  const text = failure === "paragraph limit" ? "אבג ".repeat(17000) : failure === "unsupported glyph" ? "אבג \u0590" : "אבג דהו";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)});
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancelled") controller.abort(new Error("cancel Hebrew"));
    let stderr = "";
    const execute = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 2000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "cancelled" || failure === "output limit") await assert.rejects(execute, failure === "cancelled" ? /cancel Hebrew/ : /limit/i);
    else {
      assert.equal((await execute()).exitCode, 1);
      assert.match(stderr, failure === "paragraph limit" ? /bidi paragraph working limit/ : /no supported font for U\+590/);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
