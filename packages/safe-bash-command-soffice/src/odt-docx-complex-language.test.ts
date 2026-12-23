import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./odt-docx-complex-language-cases.json" with {type: "json"};
import rfcRecorded from "./odt-docx-complex-rfc-cases.json" with {type: "json"};
import scriptRecorded from "./odt-docx-complex-script-cases.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, expected: string[][][], regionless = false) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  const paragraphs = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  const actual = paragraphs.map(paragraph => [...elements(paragraph)].filter(node => node.localName === "r").flatMap(run => {
    const language = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "lang");
    const western = attr(language, "val") ?? "en-US";
    const asian = attr(language, "eastAsia") ?? "zh-CN";
    const locale = attr(language, "bidi") ?? "hi-IN";
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return Array.from(text, character => [character, western, asian, regionless ? new Intl.Locale(locale).maximize().toString() : locale]);
  }));
  assert.deepEqual(actual, expected.map(paragraph => paragraph.flatMap(([text, western, asian, locale]) => Array.from(text!, character => [character, western, asian, regionless ? new Intl.Locale(locale!).maximize().toString() : locale]))));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel complex-script language conversion");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.odt", input); await writeFuseFile(backing, "/source.docx", previous);
    let diagnostic = "";
    const pending = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource(""),
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/source.odt"]),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (failure) {
      await assert.rejects(async () => await pending, failure === "output limit" ? {message: "Output byte limit exceeded"} : error => error === reason);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), previous);
    } else assert.equal((await pending).exitCode, 0, diagnostic);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    return await readFuseFile(backing, "/source.docx");
  } finally {await backing.destroy();}
}

for (const entry of recorded.cases) it(`preserves recorded complex-script language: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-complex-language/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs, entry.regionless);
});
for (const entry of rfcRecorded.cases) it(`preserves recorded complex-script RFC language: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-complex-rfc/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs);
});
for (const entry of scriptRecorded.cases) it(`preserves recorded complex-script script: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-complex-script/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs);
});
it("keeps the stripped complex-script control pair-only", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-complex-script/complex-kashmiri-arab-without-script.odt", import.meta.url)));
  inspect(await convert(input), [[["Before idi istanbul after.", "en-US", "zh-CN", "ks-IN"]], [["Second reset.", "en-US", "zh-CN", "hi-IN"]]]);
});
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, automatic: string, named = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("restores nested language and country overrides, defaults, and empty spans", async () => {
  const input = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Arabic">C<text:span text:style-name="Egypt">D</text:span>E</text:span>F<text:span text:style-name="Arabic"/>G</text:p><text:p>H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Arabic", "text", 'style:language-complex="ar" style:country-complex="SA"') + style("Egypt", "text", 'style:country-complex="EG"'),
    '<style:default-style style:family="paragraph"><style:text-properties style:language-complex="hi" style:country-complex="IN"/></style:default-style>' + style("Parent", "paragraph", 'style:language-complex="he" style:country-complex="IL"'));
  inspect(await convert(input), [[["A", "en-US", "zh-CN", "hi-IN"]], [["B", "en-US", "zh-CN", "he-IL"], ["C", "en-US", "zh-CN", "ar-SA"], ["D", "en-US", "zh-CN", "ar-EG"], ["E", "en-US", "zh-CN", "ar-SA"], ["FG", "en-US", "zh-CN", "he-IL"]], [["H", "en-US", "zh-CN", "hi-IN"]]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps language conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="P">Before idi istanbul after.</text:p>', style("P", "paragraph", 'style:rfc-language-tag-complex="ar-SA-u-nu-latn"')), failure);
});
for (const [attributes, locale] of [
  ['style:language-complex="he" style:country-complex="IL"', "he-IL"],
  ['style:rfc-language-tag-complex="fa-IR-u-nu-arabext"', "fa-IR-u-nu-arabext"],
  ['style:language-complex="ks" style:script-complex="Arab" style:country-complex="IN"', "ks-Arab-IN"]
] as const) it(`keeps ${locale} across paged UTF-8 text and preserves other run properties`, async () => {
  const text = "é".repeat(8200) + "&amp;&lt;中Z";
  const properties = 'fo:font-weight="bold" fo:font-style="italic" fo:font-size="14pt" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single"';
  const plain = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties)));
  const localized = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties + " " + attributes)));
  inspect(localized, [[["é".repeat(8200) + "&<中Z", "en-US", "zh-CN", locale]]]);
  const before = readZipArchiveEntries(plain), after = readZipArchiveEntries(localized);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, bytes] of before) {
    if (name !== "word/document.xml") assert.deepEqual(after.get(name), bytes, name);
  }
  const original = parseXml(decode(before.get("word/document.xml"))), updated = parseXml(decode(after.get("word/document.xml")));
  const withoutLanguage = (node: XmlElement): unknown => ({name: node.name, attributes: node.attributes, text: node.text, children: node.children.filter(child => child.localName !== "lang").map(withoutLanguage)});
  assert.deepEqual(withoutLanguage(updated), withoutLanguage(original));
});
it("inherits full complex-script tags through defaults and restores nested pair-only resets", async () => {
  const input = document('<text:p>A<text:span text:style-name="Hebrew">B<text:span text:style-name="Tag">C</text:span>D</text:span>E<text:span text:style-name="None">F</text:span><text:span text:style-name="Empty">G</text:span><text:span text:style-name="Tag"/>H</text:p>',
    style("Hebrew", "text", 'style:language-complex="he" style:country-complex="IL"') + style("Tag", "text", 'style:rfc-language-tag-complex="ar-SA-u-nu-arab"') + style("None", "text", 'style:rfc-language-tag-complex="none"') + style("Empty", "text", 'style:rfc-language-tag-complex=""'),
    '<style:default-style style:family="paragraph"><style:text-properties style:rfc-language-tag-complex="ar-SA-u-nu-latn" style:language-complex="hi" style:country-complex="IN"/></style:default-style>');
  inspect(await convert(input), [[["A", "en-US", "zh-CN", "ar-SA-u-nu-latn"], ["B", "en-US", "zh-CN", "he-IL"], ["C", "en-US", "zh-CN", "ar-SA-u-nu-arab"], ["D", "en-US", "zh-CN", "he-IL"], ["EFGH", "en-US", "zh-CN", "ar-SA-u-nu-latn"]]]);
});
it("inherits complex scripts and restores nested pair and full-tag overrides", async () => {
  const input = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Pair">C<text:span text:style-name="Tag">D</text:span>E</text:span>F<text:span text:style-name="Pair"/>G</text:p><text:p>H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Pair", "text", 'style:language-complex="hi" style:country-complex="IN"') + style("Tag", "text", 'style:script-complex="Arab" style:country-complex="IN" style:language-complex="ks" style:rfc-language-tag-complex="fa-IR-u-nu-arabext"'),
    '<style:default-style style:family="paragraph"><style:text-properties style:language-complex="ks" style:script-complex="Arab" style:country-complex="IN"/></style:default-style>' + style("Parent", "paragraph", 'style:script-complex="Deva" style:country-complex="IN" style:language-complex="sd"'));
  inspect(await convert(input), [[["A", "en-US", "zh-CN", "ks-Arab-IN"]], [["B", "en-US", "zh-CN", "sd-Deva-IN"], ["C", "en-US", "zh-CN", "hi-IN"], ["D", "en-US", "zh-CN", "fa-IR-u-nu-arabext"], ["E", "en-US", "zh-CN", "hi-IN"], ["FG", "en-US", "zh-CN", "sd-Deva-IN"]], [["H", "en-US", "zh-CN", "ks-Arab-IN"]]]);
});
it("preserves an authored Punjabi script without the reference's lossy alias", async () => {
  inspect(await convert(document('<text:p text:style-name="P">A</text:p>', style("P", "paragraph", 'style:language-complex="pa" style:script-complex="Guru" style:country-complex="PK"'))), [[["A", "en-US", "zh-CN", "pa-Guru-PK"]]]);
});
for (const script of ["none", "", "invalid", "Arab-extra", "1rab", "x".repeat(65)]) it(`ignores an invalid or absent complex script: ${script}`, async () => {
  inspect(await convert(document('<text:p text:style-name="P">A</text:p>', style("P", "paragraph", `style:language-complex="ks" style:country-complex="IN" style:script-complex="${script}"`))), [[["A", "en-US", "zh-CN", "ks-IN"]]]);
});
