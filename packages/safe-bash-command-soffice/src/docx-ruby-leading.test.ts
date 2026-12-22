import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-ruby-leading/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Three explicit lines at
// 100/115/150/200% isolate proportional leading from soft wrapping.
for (const route of ["command", "sync", "file", "async"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name === "ruby-6000-l480-center-breaks")) {
  it(`preserves ruby annotation reserve with proportional spacing: ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-ruby-leading/${reference.name}.docx`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(input, original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, reference.pages.length);
      for (const [pageIndex, expected] of reference.pages.entries()) {
        const page = pdf.getPage(pageIndex), glyphs = page.evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.glyphs.map(glyph => glyph.text).join(""));
        assert.equal(glyphs.length, expected.glyphs.length);
        for (const [index, glyph] of glyphs.entries()) {
          const target = expected.glyphs[index]!;
          assert.equal(glyph.fontSize, target.size);
          assert.ok(Math.abs(page.height - glyph.baselineY - target.y) < 0.001,
            `glyph ${index} ${target.text}: baseline ${page.height - glyph.baselineY}, expected ${target.y}`);
        }
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
        route === "command" || route === "file" ? ["input.docx", "input.pdf"] : ["input.docx"]);
    } finally {await fs.destroy();}
  });
}
