import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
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
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  } finally {await fs.destroy();}
}
const fill = (paragraph: XmlElement) => {
  const shading = paragraph.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "shd");
  if (!shading) return undefined;
  assert.equal(attribute(shading, "val"), "clear");
  return attribute(shading, "fill");
};
function textProperties(paragraphs: XmlElement[], family: string) {
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["First", "Reset", "Resume"].map(marker => `${marker} marker: Alpha beta.`));
  for (const p of paragraphs) {
    const spacing = p.children.find(n => n.localName === "pPr")!.children.find(n => n.localName === "spacing")!;
    assert.equal(attribute(spacing, "before"), "0");
    assert.equal(attribute(spacing, "after"), "240");
    for (const run of [...elements(p)].filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!.children;
      assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), family);
      assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
      assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
      assert.ok(properties.every(n => n.localName !== "shd" && n.localName !== "highlight"));
    }
  }
}

// Effective saved-DOCX fills recorded with @matbee/libreoffice-converter 2.7.2.
// Legacy transparent on a colored parent (including paragraph defaults) inherits
// its fill. Default transparency may export clear/auto, also meaning no paint.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]] as const) {
  for (const mode of ["direct", "inherited", "default"]) for (const [color, expected] of [["yellow", "FFFF00"], ["red", "D22B2B"], ["black", "000000"], ["white", "FFFFFF"], ["transparent", undefined]] as const) {
    it(`preserves ODT paragraph shading (${font}, ${mode}, ${color})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-paragraph-background/${font}-${mode}-${color}.odt`, import.meta.url)));
      const paragraphs = await convert(input);
      assert.deepEqual(paragraphs.map(fill), [expected, expected, expected]);
      textProperties(paragraphs, family);
    });
  }
}

// draw:fill=none retains the legacy parent fill in these reference inputs;
// white overrides it, while an uncolored Base or neutral style removes it.
for (const [reset, expected] of [["none", "FFFF00"], ["white", "FFFFFF"], ["base", undefined], ["neutral", undefined]] as const) {
  it(`preserves qualified paragraph background reset (${reset})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-paragraph-background/reset-${reset}.odt`, import.meta.url)));
    const paragraphs = await convert(input);
    assert.deepEqual(paragraphs.map(fill), ["FFFF00", expected, "FFFF00"]);
    textProperties(paragraphs, "Arial");
  });
}

it("shades headings and empty paragraphs without styles.xml through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Fill" style:family="paragraph"><style:paragraph-properties fo:background-color="#123abc"/></style:style></office:automatic-styles><office:body><office:text><text:h text:style-name="Fill">Heading</text:h><text:p text:style-name="Fill"/><text:h text:style-name="Fill"/><text:p>Plain</text:p></office:text></office:body></office:document-content>')});
  assert.deepEqual((await convert(input, "file")).map(fill), ["123ABC", "123ABC", "123ABC", undefined]);
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves shaded paragraph source and destination on DOCX ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-paragraph-background/arial-direct-black.odt", import.meta.url))), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel shaded paragraph conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
