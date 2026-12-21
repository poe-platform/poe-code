import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Bold is line thickness, not font weight. Single/auto and bold have the same
// physical glyph origins; their stroke geometry is a separate comparison.
// Automatic styles still complete portions at effective strike transitions;
// unlike named styles they do not need a retained character-style hint.
const reference = [
  {family: "Arial", size: 18, font: "LiberationSans", y: 70.9, x: [54.1, 66.1, 78.088, 91.1], plain: [54.1, 66.088, 78.076, 91.072]},
  {family: "Times New Roman", size: 12, font: "LiberationSerif", y: 65.2, x: [54.1, 62.75, 70.742, 78.75], plain: [54.1, 62.764, 70.756, 78.748]},
  {family: "Courier New", size: 18, font: "LiberationMono", y: 69, x: [54.1, 64.9, 75.7, 86.5], plain: [54.1, 64.9, 75.7, 86.5]}
];
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function fixture(sample: typeof reference[number], width: string, named: boolean) {
  const properties = width === "none" ? "" : `style:text-line-through-style="solid" style:text-line-through-type="single" style:text-line-through-width="${width}"`;
  const mark = `<style:style style:name="Mark" style:family="text"><style:text-properties ${properties}/></style:style>`;
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>${named ? "" : mark}</office:automatic-styles><office:body><office:text><text:p>A<text:span text:style-name="Mark">BC</text:span>D</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="${sample.size}pt" fo:color="#3466A3"/></style:default-style>${named ? mark : ""}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
for (const route of ["command", "sync"]) for (const sample of reference) for (const width of ["none", "auto", "bold"]) for (const named of width === "auto" ? [true] : [true, false])
it(`matches recorded physical glyph origins at ODT ${width} strike boundaries (${sample.family}, ${named ? "named" : "automatic"}, ${route})`, async () => {
  const input = fixture(sample, width, named);
  let output: Uint8Array;
  if (route === "sync") {
    const original = input.slice(), files = new Map([["/input.odt", input], ["/input.pdf", new TextEncoder().encode("previous PDF")]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  for (const [index, glyph] of display.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    // The synchronous PDF writer serializes color components to six decimals.
    assert.deepEqual(glyph.color, route === "sync" ? {r: 0.203922, g: 0.4, b: 0.639216} : {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    // An empty common style keeps the same physical portion edges as a
    // decorated one. Only the empty automatic style is a plain-text control.
    const expected = width === "none" && !named ? sample.plain : sample.x;
    assert.ok(Math.abs(glyph.matrix[4] - expected[index]!) < 0.0001,
      `${glyph.unicode}: ${glyph.matrix[4]}, expected ${expected[index]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
  }
});

for (const failure of ["input", "output", "cancel"])
it(`keeps the recorded named bold span input and previous PDF atomic on ${failure}`, async () => {
  const input = fixture(reference[1]!, "bold", true), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel named span output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
