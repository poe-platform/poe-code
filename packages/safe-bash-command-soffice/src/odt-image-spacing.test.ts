import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 2.7.2 output: before/after margins move the next
// baseline by 18pt; only the before margin moves the image. No native oracle.
const reference = PdfDocument.load(new Uint8Array(readFileSync(new URL("./fixtures/odt-image-spacing/zero-wasm.pdf", import.meta.url))));
const referenceDisplay = reference.getPage(0).evaluateDisplayList();

for (const mode of ["command", "retained"] as const) {
  it(`honors image-only ODT paragraph margins (${mode})`, async () => {
    let zeroTop = 0;
    for (const [name, before, after] of [["zero", 0, 0], ["before18", 18, 0], ["after18", 0, 18]] as const) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-image-spacing/${name}.odt`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.odt"];
        const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
        const result = mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), display = page.evaluateDisplayList();
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
        const baseline = (text: string) => page.height - display.glyphs.find(glyph => glyph.unicode === text)!.baselineY;
        assert.ok(Math.abs(baseline("B") - 65.25) < 0.002, "preceding paragraph stays in place");
        assert.ok(Math.abs(baseline("A") - (103.05 + before + after)) < 0.002, `After baseline: ${baseline("A")}`);
        assert.equal(display.images.length, 1);
        const image = display.images[0]!, expected = referenceDisplay.images[0]!;
        assert.deepEqual(image.matrix.slice(0, 5), expected.matrix.slice(0, 5));
        assert.deepEqual(image.decodedRgba, expected.decodedRgba);
        const top = page.height - image.matrix[5]! - image.matrix[3]!;
        if (name === "zero") zeroTop = top;
        // Absolute image paint alignment is covered separately; spacing owns this delta.
        assert.ok(Math.abs(top - zeroTop - before) < 0.002, `${name} image top delta: ${top - zeroTop}`);
      } finally {await fs.destroy();}
    }
  });
}
