import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-default-size.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const next of node.children) yield* elements(next);
}
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");
const size = (properties: XmlElement | undefined) => {
  const value = attr(child(properties, "sz"), "val");
  return value === undefined ? undefined : Number(value) / 2;
};
async function convert(input: Uint8Array, route = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return child(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))), "body")!;
  } finally {await fs.destroy();}
}

// Recorded actual WASM exports and PDF rereads: family-only text is 12pt,
// explicit Arial 24pt / Courier New 12pt controls are unchanged. Unstyled
// paragraphs need this size on marks as well as text, including blank nodes.
// No native or live reference execution is needed for these regressions.
const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-default-size.zip", import.meta.url))));
for (const sample of recorded.cases) it(`retains recorded ordinary DOCX Western sizes: ${sample.name}`, async () => {
  const input = inputs.get(sample.name + ".odt")!;
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const paragraphs = (await convert(input)).children.filter(p => p.localName === "p");
  assert.deepEqual(paragraphs.map(p => ({text: text(p), size: size(child(child(p, "pPr"), "rPr"))})), sample.paragraphs);
  for (const p of paragraphs) for (const run of p.children.filter(n => n.localName === "r" && text(n))) {
    assert.deepEqual([size(child(run, "rPr"))], sample.glyphSizes, "visible text size from recorded WASM glyphs");
    assert.equal(child(child(run, "rPr"), "szCs"), undefined, "do not synthesize complex-script sizing");
  }
});

const document = (body: string, automatic = "", named = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles><office:styles>${named}</office:styles></office:document-styles>`)
});
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("restores the absent size after nested authored spans without changing characters (file)", async () => {
  const input = document('<text:p>A<text:span text:style-name="Large">B<text:span text:style-name="Small">é&amp;𝄞</text:span>C</text:span>D<text:tab/><text:s text:c="2"/>E</text:p><text:p/><text:p><text:span/></text:p>',
    style("Large", "text", 'fo:font-size="24pt"') + style("Small", "text", 'fo:font-size="11pt"'));
  const paragraphs = (await convert(input, "file")).children.filter(p => p.localName === "p");
  assert.deepEqual(paragraphs.map(p => size(child(child(p, "pPr"), "rPr"))), [12, 12, 12]);
  assert.deepEqual(paragraphs.map(text), ["ABé&𝄞CD  E", "", ""]);
  const runs = paragraphs[0]!.children.filter(n => n.localName === "r");
  assert.deepEqual(runs.filter(r => child(r, "t")).flatMap(r => [...text(r)].map(() => size(child(r, "rPr")))), [12, 24, 11, 11, 11, 24, 12, 12, 12, 12]);
  assert.equal(size(child(runs.find(r => child(r, "tab")), "rPr")), 12);
});
it("preserves authored default, named and automatic paragraph size overrides", async () => {
  const input = document('<text:p>A</text:p><text:p text:style-name="Base">B</text:p><text:p text:style-name="Direct">C</text:p><text:p>D</text:p>',
    style("Direct", "paragraph", 'fo:font-size="17.5pt"', "Base"),
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="11pt"/></style:default-style>' + style("Base", "paragraph", 'fo:font-size="24pt"'));
  const paragraphs = (await convert(input)).children.filter(p => p.localName === "p");
  assert.deepEqual(paragraphs.map(p => size(child(child(p, "pPr"), "rPr"))), [11, 24, 17.5, 11]);
  assert.deepEqual(paragraphs.map(p => size(child(child(p, "r"), "rPr"))), [11, 24, 17.5, 11]);
});
it("does not carry ordinary fallback sizing into list paragraphs or table cells", async () => {
  const input = document('<text:p>Before</text:p><text:list text:style-name="L"><text:list-item><text:p>Item</text:p><text:p>Continuation</text:p></text:list-item></text:list><text:list><text:list-item><text:p>Unstyled item</text:p></text:list-item></text:list><table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table><text:p>After</text:p>',
    '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style>');
  const paragraphs = [...elements(await convert(input))].filter(n => n.localName === "p");
  assert.deepEqual(paragraphs.map(text), ["Before", "Item", "Continuation", "Unstyled item", "Cell", "After"]);
  assert.deepEqual(paragraphs.map(p => size(child(child(p, "r"), "rPr"))), [12, undefined, undefined, undefined, undefined, 12]);
});
