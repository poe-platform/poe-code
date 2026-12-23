import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/odt-first-line-blank-height/metrics.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM direct ODT exports. Each sample
// contains a first line, hard-break continuation, Reset, and repeated paragraph.
for (const sample of cases) it(`matches recorded ODT blank-height metrics: ${sample.name}`, async () => {
  const page = (await convert(sample.name))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
  page.glyphs.forEach((glyph, index) => {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.001, `glyph ${index} x`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.001, `glyph ${index}: ${792 - glyph.baselineY} != ${expected.y}`);
    for (const [channel, value] of Object.entries({r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255})) assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
  });
});
it("shares retained ODT blank-height metrics with the file SDK", async () => {
  const name = "odt-blank-line-height-space-true";
  assert.deepEqual(await convert(name, "file"), await convert(name));
});
for (const failure of ["cancellation", "output limit"] as const)
it(`keeps ODT blank-height output atomic on ${failure}`, async () => {await convert("odt-blank-line-height-space-true", "command", failure);});

// Structural controls use the recorded Courier metrics; they are not additional
// independently recorded WASM conversions.
const encode = (value: string) => new TextEncoder().encode(value);
function document(body: string, value: string | undefined, width = 612, group = "ooo:configuration-settings", type = "boolean") {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Courier New" fo:font-size="12pt"/></style:style><style:style style:name="Big" style:family="text"><style:text-properties fo:font-size="36pt"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="${width}pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`),
    ...(value === undefined ? {} : {"settings.xml": encode(`<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="${group}"><config:config-item config:name="AddExternalLeading" config:type="boolean">true</config:config-item><config:config-item config:name="UnxForceZeroExtLeading" config:type="boolean">false</config:config-item><config:config-item config:name="IgnoreTabsAndBlanksForLineCalculation" config:type="${type}">${value}</config:config-item></config:config-item-set></office:settings></office:document-settings>`)})
  });
}
const bigSpace = '<text:span text:style-name="Big"><text:s/></text:span>';
for (const [value, enabled, group, type] of [
  ["true", true], ["1", true], [" true ", true], ["false", false], ["0", false],
  [undefined, false], ["", false], ["TRUE", false], ["true", false, "ooo:view-settings"],
  ["true", false, "ooo:configuration-settings", "string"]
] as const) it(`admits only explicit ODT compatibility booleans: ${value}/${group}/${type}`, async () => {
  const page = (await convert(document(`<text:p text:style-name="P">A${bigSpace}B</text:p>`, value, 612, group, type)))!;
  assert.ok(Math.abs(792 - page.glyphs[0]!.baselineY - (enabled ? 64 : 83.95)) < 0.001);
});
it("uses paragraph metrics for an all-blank first line while preserving the styled blank", async () => {
  const body = `<text:p text:style-name="P">${bigSpace}</text:p><text:p text:style-name="P">After</text:p>`;
  const page = (await convert(document(body, "true")))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), " After");
  assert.equal(page.glyphs[0]!.fontSize, 36);
  assert.ok(Math.abs(792 - page.glyphs[0]!.baselineY - 64) < 0.001, JSON.stringify(page.glyphs.map(g => [g.unicode, 792 - g.baselineY])));
  assert.ok(Math.abs(792 - page.glyphs[1]!.baselineY - 77.6) < 0.001);
});
it("keeps tall blank metrics after automatic wrapping", async () => {
  const body = `<text:p text:style-name="P">AAAA AAAA AAAA AAAA C${bigSpace}D</text:p>`;
  // Leave room for C, the 36pt blank, and D together after the first wrap.
  const enabled = (await convert(document(body, "true", 224)))!;
  const disabled = (await convert(document(body, "false", 224)))!;
  assert.deepEqual(enabled, disabled);
  assert.ok(new Set(enabled.glyphs.map(g => g.baselineY)).size > 1);
  const c = enabled.glyphs.find(g => g.unicode === "C")!, d = enabled.glyphs.find(g => g.unicode === "D")!;
  assert.equal(c.baselineY, d.baselineY);
  assert.ok(c.baselineY < enabled.glyphs[0]!.baselineY - 30);
});

async function convert(source: string | Uint8Array, route = "command", failure?: "cancellation" | "output limit") {
  const input = typeof source === "string" ? new Uint8Array(await readFile(new URL(`./fixtures/odt-first-line-blank-height/${source}.odt`, import.meta.url))) : source;
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.pdf", previous);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {if (failure === "cancellation") controller.abort();}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const execute = async () => route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    assert.equal(scratch.size, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    if (failure) {assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous); return;}
    const pdf = PdfDocument.load(await readFuseFile(backing, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
