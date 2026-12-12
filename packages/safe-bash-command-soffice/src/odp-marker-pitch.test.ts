import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Baselines recorded from LibreOffice WASM 24.8.8.0.0 (converter 2.7.2).
for (const route of ["command", "file"] as const) {
  for (const size of [8, 18]) {
    it(`keeps ${size}pt body baselines independent of marker size (${route})`, async () => {
      const fixture = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-marker-pitch/odp-marker-pitch-${name}.odp`, import.meta.url))), route);
      const plain = await fixture(`plain-${size}`);
      const body = (glyphs: typeof plain) => glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "B");
      const expected = size === 8 ? [82.857, 91.871] : [91.871, 112.025];
      for (const [index, glyph] of body(plain).entries()) assert.ok(Math.abs(540 - glyph.matrix[5] - expected[index]!) < 0.15);
      for (const kind of ["numbered", "bullet"]) for (const percent of [50, 100, 150, 200]) {
        const glyphs = await fixture(`${kind}-${size}-${percent}`);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), kind === "bullet" ? "•Alpha•Beta" : "1.Alpha2.Beta");
        for (const [index, glyph] of body(glyphs).entries()) {
          assert.equal(glyph.fontSize, size);
          assert.ok(Math.abs(glyph.matrix[5] - body(plain)[index]!.matrix[5]) < 0.15, `${kind} ${percent}% baseline ${index}: ${540 - glyph.matrix[5]}`);
        }
        for (const glyph of glyphs.filter(glyph => ["•", "1", "2", "."].includes(glyph.unicode))) assert.ok(Math.abs(glyph.fontSize - size * percent / 100) < 0.05);
      }
    });
  }
}

it("keeps large body spans and wrapped lines independent of oversized markers", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const fixture = (percent: number, large: number) => createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-size="18pt" fo:font-family="Arial"/></style:style><style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="${large}pt"/></style:style><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."><style:list-level-properties text:space-before="18pt" text:min-label-width="60pt"/><style:text-properties fo:font-size="${percent}%"/></text:list-level-style-number></text:list-style></office:automatic-styles><office:body><office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="72pt" svg:width="250pt" svg:height="300pt"><draw:text-box><text:list text:style-name="L"><text:list-item><text:p text:style-name="P">Alpha <text:span text:style-name="Large">Large</text:span> wrapped words across several lines here</text:p></text:list-item><text:list-item><text:p text:style-name="P">Beta</text:p></text:list-item></text:list></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)
  });
  const body = (glyphs: Awaited<ReturnType<typeof convert>>) => glyphs.filter(glyph => !["1", "2", "."].includes(glyph.unicode));
  const normal = body(await convert(fixture(100, 30), "command"));
  const oversized = body(await convert(fixture(200, 30), "command"));
  assert.deepEqual(oversized.map(glyph => [glyph.unicode, glyph.fontSize, glyph.matrix]), normal.map(glyph => [glyph.unicode, glyph.fontSize, glyph.matrix]));
  assert.equal(normal.find(glyph => glyph.unicode === "L")!.fontSize, 30);
  assert.ok(new Set(normal.map(glyph => glyph.matrix[5])).size >= 3);
  const small = body(await convert(fixture(100, 18), "command"));
  assert.ok(normal.find(glyph => glyph.unicode === "B")!.matrix[5] < small.find(glyph => glyph.unicode === "B")!.matrix[5]);
});
