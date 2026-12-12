import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-story-subscript/metrics.json" with {type: "json"};

// Recorded actual LibreOffice WASM 24.8.8 PDFs, @matbee/libreoffice-converter 2.7.2.
// Compare relative baselines to isolate scripts from absolute story placement.
for (const route of ["command", "file", "sync", "bytes"] as const) for (const expected of measurements)
it(`preserves DOCX ${expected.name} (${route})`, async () => {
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
    const story = glyphs.filter(g => expected.name.startsWith("header") ? g.baselineY > 720 : g.baselineY < 72);
    assert.equal(story.map(g => g.unicode).join(""), expected.text);
    assert.equal(glyphs.filter(g => !story.includes(g)).map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
    const baseline = story[0]!.baselineY, target = story.find(g => g.unicode === "X")!, after = story.find(g => g.unicode === "A")!;
    for (const glyph of story) {
      const script = glyph.unicode === "X" || glyph.unicode === "Y";
      assert.equal(glyph.fontSize, script ? expected.size : 12);
      assert.ok(Math.abs(glyph.baselineY - baseline - (script ? expected.rise : 0)) < 0.01, `${glyph.unicode} relative baseline`);
      if (script && expected.size !== 12) assert.equal(glyph.fontName, expected.font);
    }
    assert.ok(Math.abs(after.matrix[4]! - target.matrix[4]! - expected.afterAdvance) < 0.12, "advance uses the painted script size");
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
