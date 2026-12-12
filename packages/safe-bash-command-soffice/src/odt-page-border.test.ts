import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
function document(attributes: string, text = "Visible text<text:line-break/>".repeat(100)) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>${text}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt" ${attributes}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}

for (const route of ["command", "file"] as const) {
  it(`preserves recorded Writer page border geometry and content inset (${route})`, async () => {
    const read = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-page-border/odt-paint-${name}.odt`, import.meta.url)));
    const plain = await convert(await read("plain"), route), bordered = await convert(await read("page-border"), route);
    const before = plain.getPage(0).evaluateDisplayList(), after = bordered.getPage(0).evaluateDisplayList();
    assert.equal(before.paths.length, 0);
    assert.equal(after.paths.length, 4);
    for (const path of after.paths) {
      assert.equal(path.strokeWidth, 2);
      assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    }
    assert.deepEqual(after.paths.map(path => path.segments), [
      [{kind: "move", x: 54, y: 737}, {kind: "line", x: 558, y: 737}],
      [{kind: "move", x: 55, y: 54}, {kind: "line", x: 55, y: 738}],
      [{kind: "move", x: 54, y: 55}, {kind: "line", x: 558, y: 55}],
      [{kind: "move", x: 557, y: 54}, {kind: "line", x: 557, y: 738}]
    ]);
    assert.equal(after.glyphs.length, before.glyphs.length);
    for (const [i, glyph] of after.glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - before.glyphs[i]!.matrix[4] - 8) < 0.001);
      assert.ok(Math.abs(glyph.matrix[5] - before.glyphs[i]!.matrix[5] + 8) < 0.001);
    }
  });
  // Recorded LibreOffice WASM controls retain padding even on unpainted sides.
  for (const {name, attributes, left, top} of [
    {name: "6pt padding", attributes: 'fo:padding="6pt"', left: 6, top: 6},
    {name: "12pt padding", attributes: 'fo:padding="12pt"', left: 12, top: 12},
    {name: "side padding", attributes: 'fo:padding-left="12pt" fo:padding-top="3pt"', left: 12, top: 3},
    {name: "left border and padding", attributes: 'fo:border-left="4pt solid #ff0000" fo:padding="6pt"', left: 10, top: 6},
    {name: "no border and side override", attributes: 'fo:border="none" fo:padding="6pt" fo:padding-left="0pt"', left: 0, top: 6}
  ]) it(`preserves ${name} on unpainted page sides (${route})`, async () => {
    const plain = await convert(document("", "Paragraph border"), route);
    const padded = await convert(document(attributes, "Paragraph border"), route);
    const before = plain.getPage(0).evaluateDisplayList(), after = padded.getPage(0).evaluateDisplayList();
    assert.equal(padded.pageCount, 1);
    assert.equal(after.glyphs.length, before.glyphs.length);
    for (const [i, glyph] of after.glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - before.glyphs[i]!.matrix[4] - left) < 0.001, "left inset");
      assert.ok(Math.abs(glyph.matrix[5] - before.glyphs[i]!.matrix[5] + top) < 0.001, "top inset");
    }
    assert.equal(after.paths.length, name === "left border and padding" ? 1 : 0);
    if (after.paths.length) {
      assert.equal(after.paths[0]!.strokeWidth, 4);
      assert.deepEqual(after.paths[0]!.strokeColor, {r: 1, g: 0, b: 0});
      assert.deepEqual(after.paths[0]!.segments, [{kind: "move", x: 56, y: 54}, {kind: "line", x: 56, y: 738}]);
    }
  });
  it(`uses padding without borders for wrapping and pagination on every page (${route})`, async () => {
    const text = "Visible text ".repeat(600);
    const padded = await convert(document('fo:padding="6pt" fo:padding-right="120pt" fo:padding-bottom="80pt"', text), route);
    const inset = await convert(document('fo:margin-left="60pt" fo:margin-top="60pt" fo:margin-right="174pt" fo:margin-bottom="134pt"', text), route);
    assert.ok(padded.pageCount > 1);
    assert.equal(padded.pageCount, inset.pageCount);
    let actual = "";
    for (let i = 0; i < padded.pageCount; i++) {
      const page = padded.getPage(i), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(display.paths.length, 0);
      assert.deepEqual(display.glyphs, inset.getPage(i).evaluateDisplayList().glyphs);
      for (const glyph of display.glyphs) {
        assert.ok(glyph.matrix[4] >= 60 && glyph.matrix[4] < 438);
        assert.ok(glyph.matrix[5] >= 134 && glyph.matrix[5] < 732);
        actual += glyph.unicode;
      }
    }
    assert.equal(actual.split(" ").join(""), text.split(" ").join(""));
  });
  it(`repeats borders with side overrides and paginates inside the inset (${route})`, async () => {
    const pdf = await convert(document('fo:border="2pt solid #ff0000" fo:padding="6pt" fo:border-left="none" fo:border-right="4pt solid #0000ff" fo:padding-top="10pt"'), route);
    assert.ok(pdf.pageCount > 1);
    let text = "";
    for (let i = 0; i < pdf.pageCount; i++) {
      const page = pdf.getPage(i), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(display.paths.length, 3);
      assert.equal(display.paths[2]!.strokeWidth, 4);
      assert.deepEqual(display.paths[2]!.strokeColor, {r: 0, g: 0, b: 1});
      for (const glyph of display.glyphs) {
        assert.ok(glyph.matrix[4] >= 60 && glyph.matrix[4] < 548);
        assert.ok(glyph.matrix[5] >= 62 && glyph.matrix[5] < 726);
        text += glyph.unicode;
      }
    }
    assert.equal(text, "Visible text".repeat(100));
  });
}

for (const failure of ["cancel", "input limit", "output limit"] as const) it(`preserves bordered page input and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document('fo:border="2pt solid #ff0000" fo:padding="6pt"'), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel page border publication");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.odt"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  await fs.destroy();
});
