import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-background/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array) {
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  assert.equal([...elements(document)].some(node => node.localName === "highlight"), false);
  assert.equal([...elements(document)].filter(node => node.localName === "pPr").some(node => [...elements(node)].some(child => child.localName === "shd")), false);
  return [...elements(document)].filter(node => node.localName === "r").flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const property = (name: string) => properties.find(node => node.localName === name);
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const shading = property("shd");
    return [...text].map(text => ({text, family: attribute(property("rFonts"), "ascii"), size: attribute(property("sz"), "val"), color: attribute(property("color"), "val"), shading: shading ? {fill: attribute(shading, "fill"), val: attribute(shading, "val")} : undefined}));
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

// Original inputs and resolved character w:shd values recorded with
// @matbee/libreoffice-converter 2.7.2 WASM. White/black remain RGB fills;
// transparent is an explicit auto reset, including inherited character styles.
for (const sample of recorded) it(`preserves character backgrounds for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-background/${sample.file}`, import.meta.url)));
  assert.deepEqual(inspect(await convert(input)), [...sample.text].map((text, index) => ({text, family: sample.family, size: sample.size, color: sample.color, shading: sample.shading[index]})));
});

for (const route of ["file", "map"] as const) it(`restores character shading after transparency through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-background/odt-docx-background-arial-red-nested.odt", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)).map(run => run.shading), [{fill: "D22B2B", val: "clear"}, {fill: "auto", val: "clear"}, {fill: "D22B2B", val: "clear"}]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on shaded DOCX ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-background/odt-docx-background-arial-red-nested.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});

it("keeps absent shading distinct from transparency across spans, counted spaces and paragraphs", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
    <office:automatic-styles>
      <style:style style:name="On" style:family="text"><style:text-properties fo:background-color="#000000"/></style:style>
      <style:style style:name="Off" style:family="text"><style:text-properties fo:background-color="transparent"/></style:style>
    </office:automatic-styles>
    <office:body><office:text><text:p>A<text:span text:style-name="On">B<text:span text:style-name="Off">C</text:span><text:span text:style-name="Off"/><text:s/>D</text:span>E</text:p><text:p>F</text:p></office:text></office:body>
  </office:document-content>`)});
  const runs = inspect(await convert(input));
  assert.equal(runs.map(run => run.text).join(""), "ABC DEF");
  assert.deepEqual(runs.map(run => run.shading?.fill), [undefined, "000000", "auto", "000000", "000000", undefined, undefined]);
});
