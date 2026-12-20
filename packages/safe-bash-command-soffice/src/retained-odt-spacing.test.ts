import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml } from "@poe-code/office-xml";
import { toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtSpacing } from "./retained-odt-spacing.js";

const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}">${properties}</style:style>`;
const properties = (attributes: string) => `<style:paragraph-properties ${attributes}/>`;

// Recorded LibreOfficeDev 24.8.8.0.0 WASM (Matbee 2.7.2), Arial 12pt,
// US Letter with 72pt margins. Origins are points from page top; no live oracle.
const parent = style("Parent", properties('fo:margin-bottom="12pt"'));
const child = style("Child", properties('fo:margin-top="0pt"'), "Parent");
const defaultSeven = `<style:default-style style:family="paragraph">${properties('fo:margin-bottom="7pt"')}</style:default-style>`;
for (const [name, named, automatic, expected] of [
  ["no child properties", parent, style("P1", "", "Parent"), [83.25, 109.04998779296875, 134.8499755859375]],
  ["top only", parent, style("P1", properties('fo:margin-top="0pt" fo:text-align="left"'), "Parent"), [83.25, 97.04998779296875, 110.8499755859375]],
  ["explicit bottom zero", parent, style("P1", properties('fo:margin-top="0pt" fo:text-align="left" fo:margin-bottom="0pt"'), "Parent"), [83.25, 97.04998779296875, 110.8499755859375]],
  // WASM's ODT reexport materializes bottom=0 for Child/Grand, retaining Parent's 12pt.
  ["named child top only", parent + child, style("P1", "", "Child"), [83.25, 97.04998779296875, 110.8499755859375]],
  ["named grandchild top only", parent + child + style("Grand", properties('fo:margin-top="0pt"'), "Child"), style("P1", "", "Grand"), [83.25, 97.04998779296875, 110.8499755859375]],
  ["alignment only", parent, style("P1", properties('fo:text-align="left"'), "Parent"), [83.25, 109.04998779296875, 134.8499755859375]],
  ["absent spacing", "", style("P1", properties('fo:text-align="left"')), [83.25, 97.04998779296875, 110.8499755859375]],
  ["default zero", `<style:default-style style:family="paragraph">${properties('fo:margin-bottom="0pt"')}</style:default-style>`, style("P1", properties('fo:text-align="left"')), [83.25, 97.04998779296875, 110.8499755859375]],
  ["default seven", defaultSeven, style("P1", properties('fo:text-align="left"')), [83.25, 104.04998779296875, 124.8499755859375]],
  ["default seven automatic top", defaultSeven, style("P1", properties('fo:text-align="left" fo:margin-top="0pt"')), [83.25, 104.04998779296875, 124.8499755859375]],
  ["default seven named top", defaultSeven + style("Parent", properties('fo:margin-top="0pt"')), style("P1", properties('fo:text-align="left"'), "Parent"), [83.25, 104.04998779296875, 124.8499755859375]],
  ["explicit five", "", style("P1", properties('fo:text-align="left" fo:margin-bottom="5pt"')), [83.25, 102.04998779296875, 120.8499755859375]]
] as const) it(`matches recorded retained ODT margin inheritance: ${name}`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>${named}</office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="72pt" fo:margin-bottom="72pt" fo:margin-left="72pt" fo:margin-right="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>${automatic}<style:style style:name="T1" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text>${["01", "02", "03"].map(n => `<text:p text:style-name="P1"><text:span text:style-name="T1">Line ${n}.</text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Line 01.Line 02.Line 03.");
    assert.ok(glyphs.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
    assert.equal(glyphs[0]!.matrix[4], 72.1);
    const origins = [...new Set(glyphs.map(g => page.height - g.baselineY))];
    assert.equal(origins.length, expected.length);
    for (const [index, origin] of origins.entries()) assert.ok(Math.abs(origin - expected[index]!) < 0.0001, `${origin} != ${expected[index]}`);
  } finally {await fs.destroy();}
});

for (const defaults of [undefined, {before: 2, after: 4}]) it(`resolves paired named and automatic margins with ${defaults ? "document" : "pool"} defaults`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const named = style("Base", properties('fo:margin-top="6pt" fo:margin-bottom="12pt" fo:line-height="150%"')) +
    style("Named", properties('fo:margin-top="9pt"'), "Base") +
    style("NamedBottom", properties('fo:margin-bottom="0pt"'), "Base") +
    style("NamedEmpty", "", "Base") + style("NamedAlignment", properties('fo:text-align="left"'), "Base") +
    style("Grand", properties('fo:margin-top="0pt"'), "Named");
  const automatic = style("Empty", "", "Named") + style("Unrelated", properties('fo:text-align="left"'), "Base") +
    style("Top", properties('fo:margin-top="0pt"'), "Base") + style("Bottom", properties('fo:margin-bottom="0pt"'), "Base") +
    style("Nested", "", "Top") + style("Direct", properties('fo:margin-top="3pt" fo:margin-bottom="4pt" fo:line-height="18pt"')) +
    style("Missing") + style("CycleA", "", "CycleB") + style("CycleB", "", "CycleA");
  const expected = [
    ["Empty", {before: 9, after: defaults?.after ?? 0, lineSpacing: {line: 360, rule: "auto"}}],
    ["Unrelated", {before: 6, after: 12, lineSpacing: {line: 360, rule: "auto"}}],
    ["Top", {before: 0, after: defaults?.after ?? 0, lineSpacing: {line: 360, rule: "auto"}}],
    ["Bottom", {before: defaults?.before ?? 0, after: 0, lineSpacing: {line: 360, rule: "auto"}}],
    ["Nested", {before: 0, after: defaults?.after ?? 0, lineSpacing: {line: 360, rule: "auto"}}],
    ["Direct", {before: 3, after: 4, lineSpacing: {line: 360, rule: "exact"}}],
    ["Missing", {before: defaults?.before, after: defaults?.after, lineSpacing: undefined}],
    ["Named", {before: 9, after: defaults?.after ?? 0, lineSpacing: {line: 360, rule: "auto"}}],
    ["NamedBottom", {before: defaults?.before ?? 0, after: 0, lineSpacing: {line: 360, rule: "auto"}}],
    ["NamedEmpty", {before: 6, after: 12, lineSpacing: {line: 360, rule: "auto"}}],
    ["NamedAlignment", {before: 6, after: 12, lineSpacing: {line: 360, rule: "auto"}}],
    ["Grand", {before: 0, after: defaults?.after ?? 0, lineSpacing: {line: 360, rule: "auto"}}]
  ] as const;
  const stylesXml = await openRetainedXml(toByteSource(`<office:document-styles><office:styles>${defaults ? `<style:default-style style:family="paragraph">${properties(`fo:margin-top="${defaults.before}pt" fo:margin-bottom="${defaults.after}pt"`)}</style:default-style>` : ""}${named}</office:styles><office:automatic-styles>${style("StylesAuto", properties('fo:margin-top="0pt"'), "Base")}</office:automatic-styles></office:document-styles>`), {signal, workingStorage: {fs, directory: "/"}});
  const contentXml = await openRetainedXml(toByteSource(`<office:document-content><office:automatic-styles>${automatic}</office:automatic-styles><office:body>${[...expected.map(([name]) => name), "StylesAuto", "CycleA"].map(name => `<text:p text:style-name="${name}"/>`).join("")}</office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const styles = new OfficeXml(stylesXml, storage, signal), content = new OfficeXml(contentXml, storage, signal);
    await styles.retain(); await content.retain();
    const resolve = await retainOdtSpacing(content, styles, storage, signal);
    // Repeated and reverse lookups exercise cache hits, including a cached parent.
    const paragraphs = [];
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) paragraphs.push(paragraph);
    for (const reverse of [false, true]) {
      const entries = [...expected.entries()];
      if (reverse) entries.reverse();
      for (const [index, [name, value]] of entries) assert.deepEqual(await resolve(paragraphs[index]!), value, name);
    }
    assert.deepEqual(await resolve(paragraphs[expected.length]!), expected[2][1]);
    await assert.rejects(resolve(paragraphs.at(-1)!), {message: "Invalid ODT paragraph style inheritance cycle"});
    controller.abort();
    await assert.rejects(resolve(paragraphs[0]!), {name: "AbortError"});
  } finally {
    await contentXml.close(); await stylesXml.close(); await storage.close();
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    await fs.destroy();
  }
});
