import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-story-subscript/source-bounds-wasm.json" with {type: "json"};

// Actual LibreOffice WASM 24.8.8 PDFs, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Zero-spacing controls
// isolate the source-size layout bounds from paragraph spacing.
for (const route of ["command", "file", "sync", "bytes"] as const)
for (const expected of measurements)
it(`retains ${expected.name} bounds (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-subscript/${expected.name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    const story = glyphs.filter(g => expected.kind === "header" ? g.baselineY > 712 : g.baselineY < 92), body = glyphs.filter(g => !story.includes(g));
    assert.equal(story.map(g => g.unicode).join(""), expected.text);
    const before = story.find(g => g.unicode === "B")!, script = story.find(g => g.unicode === "X")!, after = story.find(g => g.unicode === "A")!;
    assert.ok(Math.abs(script.baselineY - before.baselineY - expected.rise) < 0.01, "relative script displacement");
    const nextStart = expected.text.indexOf("Next");
    if (nextStart >= 0) assert.ok(Math.abs(story[nextStart]!.baselineY - before.baselineY - expected.baseline + expected.nextBaseline!) < 0.01, "adjacent story baseline");
    // Plain footer controls have the same one-twip device rounding difference.
    const tolerance = expected.kind === "footer" ? 0.051 : 0.011;
    for (const [index, glyph] of story.entries()) {
      const nextLine = nextStart >= 0 && index >= nextStart && index < nextStart + 4;
      const baseline = nextLine ? expected.nextBaseline! : expected.baseline;
      const rise = glyph === script ? expected.rise : 0;
      assert.ok(Math.abs(glyph.baselineY - (792 - baseline + rise)) < tolerance,
        `${glyph.unicode} baseline ${792 - glyph.baselineY}, expected ${baseline - rise}`);
      assert.equal(glyph.fontSize, glyph === script ? expected.size : 12);
    }
    if (expected.size !== 24) assert.ok(Math.abs(after.matrix[4] - script.matrix[4] - expected.advance) < 0.12, "painted-size advance");
    assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
    assert.ok(Math.abs(body[0]!.baselineY - (792 - expected.bodyBaseline)) < 0.01);
    assert.ok(Math.abs(body.find(g => g.unicode === "S")!.baselineY - (792 - expected.secondBodyBaseline)) < 0.01);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
