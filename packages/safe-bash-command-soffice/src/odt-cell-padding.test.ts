import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, file: boolean, range?: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
}

for (const file of [false, true]) it(`honors the supplied 0/18pt cell padding controls (${file ? "file" : "command"})`, async () => {
  const glyphs: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>["glyphs"][] = [];
  for (const padding of [0, 18]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-cell-padding${padding}.odt`, import.meta.url)));
    glyphs.push((await convert(input, file)).getPage(0).evaluateDisplayList().glyphs);
  }
  assert.equal(glyphs[0]!.map(g => g.unicode).join(""), "BOLD cellPLAIN cell");
  assert.equal(glyphs[1]!.length, glyphs[0]!.length);
  for (const [i, original] of glyphs[0]!.entries()) {
    const padded = glyphs[1]![i]!;
    assert.ok(Math.abs(padded.matrix[4] - original.matrix[4] - 18) < 0.001);
    assert.ok(Math.abs(padded.baselineY - original.baselineY + 18) < 0.001);
    assert.equal(padded.fontName, original.fontName);
    assert.equal(padded.fontSize, original.fontSize);
  }
});

function document(parent: string, child = "", text = "A", defaults = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:table="table" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="table-cell"><style:table-cell-properties ${defaults}/></style:default-style><style:style style:name="Parent" style:family="table-cell"><style:table-cell-properties ${parent}/></style:style><style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-weight="bold" fo:font-size="24pt"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Child" style:family="table-cell" style:parent-style-name="Parent"><style:table-cell-properties ${child}/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell table:style-name="Child"><text:p text:style-name="Large">${text}</text:p></table:table-cell><table:table-cell><text:p>B</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Z</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)
  });
}

it("resolves defaults, named parents and individual overrides without moving adjacent cells", async () => {
  const base = (await convert(document('fo:padding="0pt"'), true)).getPage(0).evaluateDisplayList().glyphs;
  const inherited = (await convert(document('fo:padding="18pt"', 'fo:padding-left="7pt" fo:padding-bottom="9pt"'), true)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(inherited[0]!.matrix[4] - base[0]!.matrix[4], 7);
  assert.equal(base[0]!.baselineY - inherited[0]!.baselineY, 18);
  assert.equal(inherited[0]!.fontSize, 24);
  assert.equal(inherited[0]!.fontName, "Helvetica-Bold");
  assert.deepEqual(inherited[1]!.matrix, base[1]!.matrix);
  assert.equal(base[2]!.baselineY - inherited[2]!.baselineY, 27);
  const defaults = (await convert(document('', '', 'A', 'fo:padding="0pt" fo:padding-left="7pt" fo:padding-top="18pt" fo:padding-bottom="9pt"'), true)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(defaults[0]!.matrix, inherited[0]!.matrix);
  const shorthand = (await convert(document('fo:padding-left="30pt" fo:padding-top="40pt"', 'fo:padding="0pt"'), true)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(shorthand[0]!.matrix, base[0]!.matrix);
});

it("reduces wrapping width by both horizontal sides and grows the row for wrapped text", async () => {
  const plain = (await convert(document('fo:padding="0pt"', '', 'mm mm mm mm'), true)).getPage(0).evaluateDisplayList().glyphs;
  for (const side of ["left", "right"]) {
    const padded = (await convert(document('fo:padding="0pt"', `fo:padding-${side}="180pt"`, 'mm mm mm mm'), true)).getPage(0).evaluateDisplayList().glyphs;
    const letters = padded.filter(g => g.unicode === "m");
    assert.equal(new Set(letters.map(g => g.baselineY)).size, 4);
    // Three additional Writer lines, using the rounded natural font height.
    assert.ok(Math.abs(plain.at(-1)!.baselineY - padded.at(-1)!.baselineY - 3 * 27.6) < 0.01);
    assert.equal(padded.find(g => g.unicode === "B")!.matrix[4], plain.find(g => g.unicode === "B")!.matrix[4]);
    assert.ok(letters.every(g => g.fontSize === 24 && g.fontName === "Helvetica-Bold"));
  }
});
