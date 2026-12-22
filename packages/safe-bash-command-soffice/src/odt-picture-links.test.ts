import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-picture-links/reference.json" with {type: "json"};

for (const kind of ["png", "jpeg"]) it(`preserves external ODT picture links without changing paint (${kind})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch picture destinations");});
  let plain: Uint8Array | undefined;
  for (const expected of reference.cases.filter(value => value.kind === kind)) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-links/${expected.file}`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const command = createSofficeCommand();
      let stderr = "";
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      assert.equal(display.annotations.length, expected.links.length, expected.file);
      for (const [index, link] of expected.links.entries()) {
        const actual = display.annotations[index]!;
        assert.equal(actual.uri, link.uri, expected.file);
        if (expected.mode !== "text-control") {
          const rect = [actual.rect[0], 792 - actual.rect[3], actual.rect[2], 792 - actual.rect[1]];
          for (let i = 0; i < 4; i++) assert.ok(Math.abs(rect[i]! - link.rect[i]!) < 0.15, `${expected.file}: ${rect} vs ${link.rect}`);
          for (const glyph of display.glyphs.filter(value => value.unicode.trim())) {
            const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
            assert.ok(x < actual.rect[0] || x > actual.rect[2] || y < actual.rect[1] || y > actual.rect[3], `unrelated ${glyph.unicode} linked`);
          }
        }
      }
      if (expected.mode !== "text-control") {
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "AlphaGammaBodymarker");
        const pixels = pdf.renderPageToPng(0, {scale: 1});
        plain ??= pixels;
        assert.deepEqual(pixels, plain, `${expected.file}: links must not change picture or text pixels`);
      }
    } finally {await fs.destroy();}
  }
  assert.equal(fetch.mock.callCount(), 0);
});

it("preserves an ODT picture destination through the byte-map API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-links/odt-picture-links-png-query-fragment.odt", import.meta.url)));
  const files = new Map([["/input.odt", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files)).exitCode, 0);
  const links = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().annotations;
  assert.deepEqual(links.map(link => link.uri), reference.cases.find(value => value.kind === "png" && value.mode === "query-fragment")!.links.map(link => link.uri));
  assert.deepEqual(files.get("/input.odt"), input);
});
