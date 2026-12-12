import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 2.7.2 controls: 28.8/72pt row pitch and an
// 86.4pt shift of following text. Absolute baselines are a separate concern.
for (const file of [false, true]) it(`honors the supplied ODT minimum row heights (${file ? "file" : "command"})`, async () => {
  const displays = [];
  for (const [name, height] of [["plain", 28.8], ["row-height", 72]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-table-layout-${name}.odt`, import.meta.url)));
    const display = await convert(input, file);
    displays.push(display);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2After");
    assert.ok(Math.abs(display.glyphs[0]!.baselineY - display.glyphs[8]!.baselineY - height) < 0.002);
    assert.ok(Math.abs(display.glyphs[8]!.baselineY - display.glyphs[16]!.baselineY - height) < 0.002);
  }
  assert.ok(Math.abs(displays[0]!.glyphs[16]!.baselineY - displays[1]!.glyphs[16]!.baselineY - 86.4) < 0.002);
});

function document(parent = "", child = "", text = "A", defaults = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:table="table" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="table-row"><style:table-row-properties ${defaults}/></style:default-style><style:style style:name="Parent" style:family="table-row"><style:table-row-properties ${parent}/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Child" style:family="table-row" style:parent-style-name="Parent"><style:table-row-properties ${child}/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row table:style-name="Child"><table:table-cell><text:p>${text}</text:p></table:table-cell><table:table-cell><text:p>B</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Z</text:p></table:table-cell></table:table-row></table:table><text:p>After</text:p></office:text></office:body></office:document-content>`)
  });
}

it("inherits named row minima and lets explicit child values override them", async () => {
  const automatic = await convert(document());
  const automaticPitch = automatic.glyphs[0]!.baselineY - automatic.glyphs[2]!.baselineY;
  for (const [parent, child, expected] of [["1in", undefined, 72], ["1in", "0.4in", 28.8], ["1in", "0pt", automaticPitch]] as const) {
    const display = await convert(document(`style:min-row-height="${parent}"`, child === undefined ? "" : `style:min-row-height="${child}"`));
    assert.ok(Math.abs(display.glyphs[0]!.baselineY - display.glyphs[2]!.baselineY - expected) < 0.002);
  }
});

it("applies default row minima to styled and unstyled rows", async () => {
  const display = await convert(document("", "", "A", 'style:min-row-height="1in"'));
  const automatic = await convert(document());
  assert.equal(display.glyphs[0]!.baselineY - display.glyphs[2]!.baselineY, 72);
  const automaticPitch = automatic.glyphs[0]!.baselineY - automatic.glyphs[2]!.baselineY;
  assert.equal(automatic.glyphs[3]!.baselineY - display.glyphs[3]!.baselineY, 2 * (72 - automaticPitch));
});

it("grows rows beyond their minimum without clipping text or overlapping following rows", async () => {
  const text = ["A", "C", "D", "E", "F", "G", "H", "I"].join("<text:line-break/>");
  const automatic = await convert(document("", "", text));
  const minimum = await convert(document('style:min-row-height="0.4in"', "", text));
  assert.deepEqual(minimum, automatic);
  assert.equal(minimum.glyphs.map(g => g.unicode).join(""), "ACDEFGHIBZAfter");
  const nextRow = minimum.glyphs[9]!.baselineY;
  assert.ok(minimum.glyphs[0]!.baselineY - nextRow > 28.8);
  assert.ok(minimum.glyphs.slice(0, 9).every(g => g.baselineY - nextRow >= g.fontSize));
  assert.ok(minimum.glyphs[10]!.baselineY < nextRow);
});
