import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-paragraph-borders/expected.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const property = (paragraph: XmlElement, name: string) => paragraph.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === name);
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    assert.ok([...elements(document)].every(n => n.localName !== "pgBorders"));
    return [...elements(document)].filter(n => n.localName === "p");
  } finally {await fs.destroy();}
}
const borders = (paragraph: XmlElement) => Object.fromEntries((property(paragraph, "pBdr")?.children ?? [])
  .filter(edge => !["nil", "none"].includes(attribute(edge, "val") ?? ""))
  .map(edge => [edge.localName, Object.fromEntries(edge.attributes.map(a => [a.localName, a.value]))]));

// Exact ODT inputs and effective saved-DOCX borders and padding recorded with
// @matbee/libreoffice-converter 2.7.2 WASM. Paragraph-default fixtures explicitly
// disable page borders so these are paragraph-only comparisons.
for (const sample of recorded) it(`preserves paragraph borders and padding (${sample.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-paragraph-borders/${sample.file}`, import.meta.url)));
  const paragraphs = await convert(input);
  assert.deepEqual(paragraphs.map(borders), [sample.borders, {}, sample.borders]);
  for (const edge of Object.keys(sample.borders)) {
    assert.equal(attribute(property(paragraphs[1]!, "pBdr")?.children.find(n => n.localName === edge), "val"), "nil");
  }
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["First", "Reset", "Resume"].map(marker => `${marker} marker: Alpha beta.`));
  for (const p of paragraphs) {
    assert.equal(attribute(property(p, "spacing"), "before"), "0");
    assert.equal(attribute(property(p, "spacing"), "after"), "240");
    for (const run of [...elements(p)].filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!.children;
      assert.equal(attribute(properties.find(n => n.localName === "rFonts"), "ascii"), sample.family);
      assert.equal(attribute(properties.find(n => n.localName === "sz"), "val"), "36");
      assert.equal(attribute(properties.find(n => n.localName === "color"), "val"), "3466A3");
    }
  }
});

it("preserves bordered headings, empty paragraphs and individual edge resets through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Border" style:family="paragraph"><style:paragraph-properties fo:border="1.5pt solid #D22B2B"/></style:style><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Border"><style:paragraph-properties fo:border-left="none" fo:border-right="0pt solid #000000"/></style:style></office:automatic-styles><office:body><office:text><text:h text:style-name="Border">Heading</text:h><text:p text:style-name="Border"/><text:h text:style-name="Border"/><text:p text:style-name="Reset">Partial reset</text:p><text:p text:style-name="Border">Resume</text:p><text:p>Plain</text:p></office:text></office:body></office:document-content>')});
  const paragraphs = await convert(input, "file");
  assert.equal(paragraphs.length, 6);
  assert.deepEqual(paragraphs.map(p => Object.keys(borders(p)).sort()), [
    ["bottom", "left", "right", "top"], ["bottom", "left", "right", "top"], ["bottom", "left", "right", "top"], ["bottom", "top"], ["bottom", "left", "right", "top"], []
  ]);
  for (const edge of ["left", "right"]) assert.equal(attribute(property(paragraphs[3]!, "pBdr")?.children.find(n => n.localName === edge), "val"), "nil");
});

for (const failure of ["input", "output", "cancel"] as const) it(`keeps source and destination on bordered DOCX ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-paragraph-borders/arial-direct-solid-all.odt", import.meta.url))), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel bordered paragraph conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

it("preserves inherited padding, per-edge zero resets and restoration through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Border" style:family="paragraph"><style:paragraph-properties fo:border="1.5pt solid #D22B2B" fo:padding="6pt"/></style:style><style:style style:name="Partial" style:family="paragraph" style:parent-style-name="Border"><style:paragraph-properties fo:padding-top="0pt" fo:padding-right="4pt"/></style:style><style:style style:name="Zero" style:family="paragraph" style:parent-style-name="Partial"><style:paragraph-properties fo:padding="0pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Border">First</text:p><text:p text:style-name="Partial">Partial</text:p><text:p text:style-name="Zero">Zero</text:p><text:p text:style-name="Partial">Partial again</text:p><text:p text:style-name="Border">Resume</text:p></office:text></office:body></office:document-content>')});
  const paragraphs = await convert(input, "file");
  assert.deepEqual(paragraphs.map(p => ["top", "right", "bottom", "left"].map(edge => borders(p)[edge]!.space)), [
    ["6", "6", "6", "6"], ["0", "4", "6", "6"], ["0", "0", "0", "0"], ["0", "4", "6", "6"], ["6", "6", "6", "6"]
  ]);
});
