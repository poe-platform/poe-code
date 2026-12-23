import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./odt-docx-western-language-cases.json" with {type: "json"};
import rfcRecorded from "./odt-docx-western-rfc-cases.json" with {type: "json"};
import scriptRecorded from "./odt-docx-western-script-cases.json" with {type: "json"};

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
    const locale = attr(language, "val") ?? "en-US";
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return Array.from(text, character => [character, regionless ? new Intl.Locale(locale).maximize().toString() : locale]);
  }));
  assert.deepEqual(actual, expected.map(paragraph => paragraph.flatMap(([text, locale]) => Array.from(text!, character => [character, regionless ? new Intl.Locale(locale!).maximize().toString() : locale]))));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel Western language conversion");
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

for (const entry of recorded.cases) it(`preserves recorded Western language: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-western-language/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs, entry.regionless);
});
for (const entry of rfcRecorded.cases) it(`preserves recorded Western RFC language: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-western-rfc/${entry.name}.odt`, import.meta.url)));
  const output = await convert(input);
  inspect(output, entry.paragraphs);
  const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  for (const paragraph of [...elements(root)].filter(node => node.localName === "p")) {
    const text = [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join("");
    for (const language of [...elements(paragraph)].filter(node => node.localName === "lang")) {
      assert.equal(attr(language, "eastAsia"), entry.name === "combined" && text.startsWith("Before") ? "zh-Latn-pinyin" : "zh-CN");
      assert.equal(attr(language, "bidi"), entry.name === "combined" && text.startsWith("Before") ? "ar-SA-u-nu-latn" : "hi-IN");
    }
  }
});
for (const entry of scriptRecorded.cases) it(`preserves recorded Western script: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-western-script/${entry.name}.odt`, import.meta.url)));
  const output = await convert(input);
  inspect(output, entry.paragraphs.map(paragraph => paragraph.map(([text, western]) => [text!, western!])));
  const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  for (const language of [...elements(root)].filter(node => node.localName === "lang")) {
    assert.equal(attr(language, "eastAsia"), "zh-CN");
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
  const input = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="German">C<text:span text:style-name="Austria">D</text:span>E</text:span>F<text:span text:style-name="German"/>G</text:p><text:p>H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("German", "text", 'fo:language="de" fo:country="DE"') + style("Austria", "text", 'fo:country="AT"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:language="en" fo:country="US"/></style:default-style>' + style("Parent", "paragraph", 'fo:language="fr" fo:country="FR"'));
  inspect(await convert(input), [[["A", "en-US"]], [["B", "fr-FR"], ["C", "de-DE"], ["D", "de-AT"], ["E", "de-DE"], ["FG", "fr-FR"]], [["H", "en-US"]]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps language conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="P">Before idi istanbul after.</text:p>', style("P", "paragraph", 'fo:language="sr" fo:script="Latn" fo:country="RS"')), failure);
});
for (const [attributes, locale] of [
  ['fo:language="fr" fo:country="FR"', "fr-FR"],
  ['fo:language="sr" fo:script="Latn" fo:country="RS"', "sr-Latn-RS"],
  ['style:rfc-language-tag="sl-rozaj-biske"', "sl-rozaj-biske"]
] as const) it(`keeps ${locale} across paged UTF-8 text and preserves other run properties`, async () => {
  const text = "é".repeat(8200) + "&amp;&lt;中Z";
  const properties = 'fo:font-weight="bold" fo:font-style="italic" fo:font-size="14pt" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single"';
  const plain = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties)));
  const localized = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties + " " + attributes)));
  inspect(localized, [[["é".repeat(8200) + "&<中Z", locale]]]);
  const before = readZipArchiveEntries(plain), after = readZipArchiveEntries(localized);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, bytes] of before) {
    if (name !== "word/document.xml") assert.deepEqual(after.get(name), bytes, name);
  }
  const original = parseXml(decode(before.get("word/document.xml"))), updated = parseXml(decode(after.get("word/document.xml")));
  const withoutLanguage = (node: XmlElement): unknown => ({name: node.name, attributes: node.attributes, text: node.text, children: node.children.filter(child => child.localName !== "lang").map(withoutLanguage)});
  assert.deepEqual(withoutLanguage(updated), withoutLanguage(original));
});
it("inherits full Western tags through defaults and restores nested pair-only resets", async () => {
  const input = document('<text:p>A<text:span text:style-name="German">B<text:span text:style-name="Tag">C</text:span>D</text:span>E<text:span text:style-name="None">F</text:span><text:span text:style-name="Empty">G</text:span><text:span text:style-name="Tag"/>H</text:p>',
    style("German", "text", 'fo:language="de" fo:country="DE"') + style("Tag", "text", 'style:rfc-language-tag="de-DE-1901"') + style("None", "text", 'style:rfc-language-tag="none"') + style("Empty", "text", 'style:rfc-language-tag=""'),
    '<style:default-style style:family="paragraph"><style:text-properties style:rfc-language-tag="sl-rozaj-biske" fo:language="en" fo:country="US"/></style:default-style>');
  inspect(await convert(input), [[["A", "sl-rozaj-biske"], ["B", "de-DE"], ["C", "de-DE-1901"], ["D", "de-DE"], ["EFGH", "sl-rozaj-biske"]]]);
});
it("inherits Western scripts from defaults and restores nested pair and full-tag overrides", async () => {
  const input = document('<text:p>A<text:span text:style-name="Pair">B<text:span text:style-name="Tag">C</text:span>D</text:span>E<text:span text:style-name="Latin"/>F</text:p>',
    style("Pair", "text", 'fo:language="sr" fo:country="RS"') + style("Tag", "text", 'fo:language="sr" fo:script="Latn" fo:country="RS" style:rfc-language-tag="sl-rozaj-biske"') + style("Latin", "text", 'fo:language="az" fo:script="Latn" fo:country="AZ"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:language="az" fo:script="Cyrl" fo:country="AZ"/></style:default-style>');
  inspect(await convert(input), [[["A", "az-Cyrl-AZ"], ["B", "sr-RS"], ["C", "sl-rozaj-biske"], ["D", "sr-RS"], ["EF", "az-Cyrl-AZ"]]]);
});
for (const script of ["none", "", "invalid", "Latn-extra", "1atn", "x".repeat(65)]) it(`ignores an invalid or absent Western script: ${script}`, async () => {
  inspect(await convert(document('<text:p text:style-name="P">A</text:p>', style("P", "paragraph", `fo:language="sr" fo:country="RS" fo:script="${script}"`))), [[["A", "sr-RS"]]]);
});
