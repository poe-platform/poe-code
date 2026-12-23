import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./odt-docx-asian-language-cases.json" with {type: "json"};
import rfcRecorded from "./odt-docx-asian-rfc-cases.json" with {type: "json"};
import scriptRecorded from "./odt-docx-asian-script-cases.json" with {type: "json"};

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
    const locale = attr(language, "eastAsia") ?? "zh-CN";
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return Array.from(text, character => [character, western, regionless ? new Intl.Locale(locale).maximize().toString() : locale]);
  }));
  assert.deepEqual(actual, expected.map(paragraph => paragraph.flatMap(([text, western, locale]) => Array.from(text!, character => [character, western, regionless ? new Intl.Locale(locale!).maximize().toString() : locale]))));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel East Asian language conversion");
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

for (const entry of recorded.cases) it(`preserves recorded East Asian language: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-asian-language/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs, entry.regionless);
});
for (const entry of rfcRecorded.cases) it(`preserves recorded East Asian RFC language: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-asian-rfc/${entry.name}.odt`, import.meta.url)));
  const output = await convert(input);
  inspect(output, entry.paragraphs);
  const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  for (const paragraph of [...elements(root)].filter(node => node.localName === "p")) {
    const text = [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join("");
    for (const language of [...elements(paragraph)].filter(node => node.localName === "lang")) {
      assert.equal(attr(language, "bidi"), entry.name === "combined" && text.startsWith("Before") ? "ar-SA-u-nu-latn" : "hi-IN");
    }
  }
});
for (const entry of scriptRecorded.cases) it(`preserves recorded East Asian script: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-asian-script/${entry.name}.odt`, import.meta.url)));
  const output = await convert(input);
  inspect(output, entry.paragraphs);
  const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  for (const language of [...elements(root)].filter(node => node.localName === "lang")) {
    assert.equal(attr(language, "bidi"), "hi-IN");
  }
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
  const input = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Chinese">C<text:span text:style-name="HongKong">D</text:span>E</text:span>F<text:span text:style-name="Chinese"/>G</text:p><text:p>H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Chinese", "text", 'style:language-asian="zh" style:country-asian="TW"') + style("HongKong", "text", 'style:country-asian="HK"'),
    '<style:default-style style:family="paragraph"><style:text-properties style:language-asian="zh" style:country-asian="CN"/></style:default-style>' + style("Parent", "paragraph", 'style:language-asian="ja" style:country-asian="JP"'));
  inspect(await convert(input), [[["A", "en-US", "zh-CN"]], [["B", "en-US", "ja-JP"], ["C", "en-US", "zh-TW"], ["D", "en-US", "zh-HK"], ["E", "en-US", "zh-TW"], ["FG", "en-US", "ja-JP"]], [["H", "en-US", "zh-CN"]]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps language conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="P">Before idi istanbul after.</text:p>', style("P", "paragraph", 'style:rfc-language-tag-asian="zh-Latn-pinyin"')), failure);
});
for (const [attributes, locale] of [
  ['style:language-asian="ja" style:country-asian="JP"', "ja-JP"],
  ['style:rfc-language-tag-asian="zh-Hant-TW-u-nu-hanidec"', "zh-Hant-TW-u-nu-hanidec"],
  ['style:language-asian="zh" style:script-asian="Hans" style:country-asian="HK"', "zh-Hans-HK"]
] as const) it(`keeps ${locale} across paged UTF-8 text and preserves other run properties`, async () => {
  const text = "é".repeat(8200) + "&amp;&lt;中Z";
  const properties = 'fo:font-weight="bold" fo:font-style="italic" fo:font-size="14pt" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single"';
  const plain = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties)));
  const localized = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties + " " + attributes)));
  inspect(localized, [[["é".repeat(8200) + "&<中Z", "en-US", locale]]]);
  const before = readZipArchiveEntries(plain), after = readZipArchiveEntries(localized);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, bytes] of before) {
    if (name !== "word/document.xml") assert.deepEqual(after.get(name), bytes, name);
  }
  const original = parseXml(decode(before.get("word/document.xml"))), updated = parseXml(decode(after.get("word/document.xml")));
  const withoutLanguage = (node: XmlElement): unknown => ({name: node.name, attributes: node.attributes, text: node.text, children: node.children.filter(child => child.localName !== "lang").map(withoutLanguage)});
  assert.deepEqual(withoutLanguage(updated), withoutLanguage(original));
});
it("inherits full East Asian tags through defaults and restores nested pair-only resets", async () => {
  const input = document('<text:p>A<text:span text:style-name="Japanese">B<text:span text:style-name="Tag">C</text:span>D</text:span>E<text:span text:style-name="None">F</text:span><text:span text:style-name="Empty">G</text:span><text:span text:style-name="Tag"/>H</text:p>',
    style("Japanese", "text", 'style:language-asian="ja" style:country-asian="JP"') + style("Tag", "text", 'style:rfc-language-tag-asian="zh-Latn-wadegile"') + style("None", "text", 'style:rfc-language-tag-asian="none"') + style("Empty", "text", 'style:rfc-language-tag-asian=""'),
    '<style:default-style style:family="paragraph"><style:text-properties style:rfc-language-tag-asian="zh-Latn-pinyin" style:language-asian="zh" style:country-asian="CN"/></style:default-style>');
  inspect(await convert(input), [[["A", "en-US", "zh-Latn-pinyin"], ["B", "en-US", "ja-JP"], ["C", "en-US", "zh-Latn-wadegile"], ["D", "en-US", "ja-JP"], ["EFGH", "en-US", "zh-Latn-pinyin"]]]);
});
it("inherits East Asian scripts from defaults and restores nested pair and full-tag overrides", async () => {
  const input = document('<text:p>A<text:span text:style-name="Pair">B<text:span text:style-name="Tag">C</text:span>D</text:span>E<text:span text:style-name="Simplified"/>F</text:p>',
    style("Pair", "text", 'style:language-asian="zh" style:country-asian="HK"') + style("Tag", "text", 'style:language-asian="zh" style:script-asian="Hans" style:country-asian="HK" style:rfc-language-tag-asian="zh-Latn-pinyin"') + style("Simplified", "text", 'style:language-asian="zh" style:script-asian="Hans" style:country-asian="HK"'),
    '<style:default-style style:family="paragraph"><style:text-properties style:language-asian="zh" style:script-asian="Hant" style:country-asian="CN"/></style:default-style>');
  inspect(await convert(input), [[["A", "en-US", "zh-Hant-CN"], ["B", "en-US", "zh-HK"], ["C", "en-US", "zh-Latn-pinyin"], ["D", "en-US", "zh-HK"], ["EF", "en-US", "zh-Hant-CN"]]]);
});
for (const script of ["none", "", "invalid", "Hans-extra", "1ans", "x".repeat(65)]) it(`ignores an invalid or absent East Asian script: ${script}`, async () => {
  inspect(await convert(document('<text:p text:style-name="P">A</text:p>', style("P", "paragraph", `style:language-asian="zh" style:country-asian="HK" style:script-asian="${script}"`))), [[["A", "en-US", "zh-HK"]]]);
});
