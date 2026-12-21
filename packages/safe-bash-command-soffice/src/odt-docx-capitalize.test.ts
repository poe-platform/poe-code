import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-capitalize/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array) {
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  return [...elements(document)].filter(node => node.localName === "r").flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const property = (name: string) => properties.find(node => node.localName === name);
    for (const name of ["caps", "smallCaps"]) assert.ok(!property(name) || ["0", "false", "off"].includes(attribute(property(name), "val") ?? ""));
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return [...text].map(text => ({text, family: attribute(property("rFonts"), "ascii"), size: attribute(property("sz"), "val"), color: attribute(property("color"), "val")}));
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "map" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  const io = {stdout: {async write() {}}, stderr: {async write() {}}};
  const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  assert.deepEqual(files.get("/input.odt"), original);
  return route === "map" ? files.get("/input.docx")! : readFuseFile(fs, "/input.docx");
}

// Original ODT inputs and saved text recorded with @matbee/libreoffice-converter
// 2.7.2 WASM: three fonts, inherited/reset scopes, and spans starting midword.
for (const sample of recorded) it(`matches recorded DOCX capitalization for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-capitalize/${sample.file}`, import.meta.url)));
  assert.deepEqual(inspect(await convert(input)), [...sample.text].map(text => ({text, family: sample.family, size: "36", color: "3466A3"})));
});

for (const route of ["file", "map"] as const) it(`restores capitalization after a midword reset through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-capitalize/odt-docx-capitalization-arial-capitalize-nested-midword.odt", import.meta.url)));
  assert.equal(inspect(await convert(input, route)).map(run => run.text).join(""), "Abcd efg Hij");
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on capitalized DOCX ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-capitalize/odt-docx-capitalization-arial-capitalize-nested-midword.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});

it("keeps word boundaries across unstyled spans, counted spaces, tabs, paragraphs and storage chunks", async () => {
  const longWord = "x".repeat(4095);
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="On" style:family="paragraph"><style:text-properties fo:text-transform="capitalize"/></style:style>
        <style:style style:name="Off" style:family="text"><style:text-properties fo:text-transform="none"/></style:style>
      </office:automatic-styles>
      <office:body><office:text><text:p text:style-name="On">a<text:span>b<text:s text:c="2"/>c<text:tab/>d<text:span text:style-name="Off">e f</text:span>g h</text:span>i</text:p><text:p text:style-name="On">${longWord}éz aBc</text:p><text:p>j</text:p></office:text></office:body>
    </office:document-content>`)});
  assert.equal(inspect(await convert(input)).map(run => run.text).join(""), `Ab  CDe fg HiX${longWord.slice(1)}éz ABcj`);
});
