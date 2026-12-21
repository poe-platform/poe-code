import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const output = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: output})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
            stdin: toByteSource(""), stdout: {async write() {}}, stderr: output});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const retained = route === "command" || route === "file";
      assert.deepEqual(retained ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
      const document = PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
      assert.equal(document.pageCount, 1);
      return document.getPage(0).evaluateDisplayList();
    } finally { await fs.destroy(); }
  }

  if (route === "command" || route === "sync") it(`keeps RGB shading, palette highlight and resets distinct (${route})`, async () => {
    const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      "word/document.xml": `<w:document xmlns:w="${namespace}" xmlns:r="${relationships}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>`,
      "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${relationships}/header" Target="header.xml"/></Relationships>`,
      "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:shd w:val="clear" w:fill="A0B0C0"/></w:rPr></w:style><w:style w:type="character" w:styleId="Shade"><w:name w:val="Shade"/><w:basedOn w:val="Base"/></w:style></w:styles>`,
      "word/header.xml": `<w:hdr xmlns:w="${namespace}"><w:p>${run("Before")}${run("RGB", '<w:rStyle w:val="Shade"/>')}${run("Reset", '<w:rStyle w:val="Shade"/><w:shd w:val="nil"/>')}${run("Black", '<w:shd w:val="solid" w:color="000000" w:fill="FFFFFF"/>')}${run("Plain")}${run("Yellow", '<w:shd w:val="solid" w:color="0000FF"/><w:highlight w:val="yellow"/>')}${run("Blue", '<w:shd w:val="solid" w:color="0000FF"/><w:highlight w:val="none"/>')}</w:p></w:hdr>`
    }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    const display = await convert(input);
    assert.equal(display.paths.length, 4);
    for (const [index, [text, color]] of [["RGB", [160, 176, 192]], ["Black", [0, 0, 0]], ["Yellow", [255, 255, 0]], ["Blue", [0, 0, 255]]].entries()) {
      const path = display.paths[index]!, rectangle = path.segments[0]!;
      assert.deepEqual(Object.values(path.fillColor!).map(v => Math.round(v * 255)), color);
      assert.equal(rectangle.kind, "rect");
      if (rectangle.kind !== "rect") throw new Error("expected background rectangle");
      assert.equal(display.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > rectangle.x && g.matrix[4] + g.advanceWidth / 2 < rectangle.x + rectangle.width && g.baselineY > rectangle.y && g.baselineY < rectangle.y + rectangle.height).map(g => g.unicode).join(""), text);
    }
  });

  for (const kind of ["header", "footer"] as const) it(`preserves ${kind} run shading and geometry (${route})`, async () => {
    // Reference inputs omit only unused Word stylesWithEffects to bound fixture IO.
    const fixture = async (variant: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-story-shading/${kind}-${variant}.docx`, import.meta.url)));
    const plain = await convert(await fixture("plain"));
    assert.equal(plain.paths.length, 0);
    const geometry = (display: typeof plain) => display.glyphs.map(g => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, color: g.color}));
    for (const variant of ["clear", "solid", "inherited", "reset", "small"]) {
      const display = await convert(await fixture(variant));
      if (variant !== "small") assert.deepEqual(geometry(display), geometry(plain), `${variant} preserves all glyphs and body layout`);
      if (variant === "reset") { assert.equal(display.paths.length, 0); continue; }
      assert.equal(display.paths.length, 1, `${variant} paints one run background`);
      const path = display.paths[0]!;
      assert.deepEqual(path.fillColor, variant === "solid" ? {r: 0, g: 0, b: 1} : {r: 1, g: 1, b: 0});
      assert.equal(path.segments.length, 1);
      const rectangle = path.segments[0]!;
      assert.equal(rectangle.kind, "rect");
      if (rectangle.kind !== "rect") throw new Error("expected background rectangle");
      // Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8
      // reference bounds in PDF coordinates (one twip tolerance for rounding).
      const small = variant === "small";
      const expected = [128.7, kind === "header" ? small ? 742.25 : 728.45 : 48.05, small ? 37.95 : 75.95, small ? 13.75 : 27.55];
      [rectangle.x, rectangle.y, rectangle.width, rectangle.height].forEach((value, i) =>
        assert.ok(Math.abs(value - expected[i]!) <= 0.06, `${variant}: ${value} != ${expected[i]}`));
      const covered = display.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > rectangle.x && g.matrix[4] + g.advanceWidth / 2 < rectangle.x + rectangle.width && g.baselineY > rectangle.y && g.baselineY < rectangle.y + rectangle.height);
      assert.equal(covered.map(g => g.unicode).join(""), "HH HH", "includes the space, excludes unshaded neighbors");
      for (const glyph of covered) {
        assert.equal(glyph.fontSize, small ? 12 : 24);
        assert.deepEqual(glyph.color, {r: 0.8, g: 0, b: 0});
      }
      const operation = display.operations!.findIndex(op => op.kind === "path" && op.value === path);
      assert.ok(display.operations!.slice(operation + 1).some(op => op.kind === "glyph" && op.value === covered[0]), "background precedes the red glyphs");
    }
  });
}
