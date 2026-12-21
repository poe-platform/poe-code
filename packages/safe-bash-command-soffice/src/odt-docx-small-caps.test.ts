import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-small-caps/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array, part = "document") {
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(`word/${part}.xml`)));
  return [...elements(document)].filter(node => node.localName === "r").flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const property = (name: string) => properties.find(node => node.localName === name);
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    assert.ok(!property("caps") || ["0", "false", "off"].includes(attribute(property("caps"), "val") ?? ""), "small caps must not enable full-size capitals");
    return [...text].map(text => ({text, smallCaps: !!property("smallCaps") && !["0", "false", "off"].includes(attribute(property("smallCaps"), "val") ?? ""),
      family: attribute(property("rFonts"), "ascii"), size: attribute(property("sz"), "val"), color: attribute(property("color"), "val")}));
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

// Original ODT inputs and resolved DOCX run/style properties recorded with
// @matbee/libreoffice-converter 2.7.2 WASM, including all three fonts, four placements, and plain controls.
for (const sample of recorded) it(`matches recorded DOCX small-caps formatting for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-small-caps/${sample.file}`, import.meta.url)));
  const output = await convert(input);
  if (sample.file.includes("-small-caps-nested")) {
    const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
    const reset = [...elements(xml)].find(node => node.localName === "r" && [...elements(node)].some(child => child.localName === "t" && child.text === "dEf"))!;
    assert.equal(attribute([...elements(reset)].find(node => node.localName === "smallCaps"), "val"), "0");
  }
  assert.deepEqual(inspect(output), sample.runs.flatMap(run => [...run.text].map(text => ({text, smallCaps: run.smallCaps, family: sample.family, size: "36", color: "3466A3"}))));
});

for (const route of ["file", "map"] as const) it(`preserves small caps with a nested reset through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-small-caps/odt-docx-case-arial-small-caps-nested.odt", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)).map(run => run.smallCaps), [
    ...Array<boolean>(4).fill(true), ...Array<boolean>(3).fill(false), ...Array<boolean>(4).fill(true)
  ]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on small-caps DOCX ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-small-caps/odt-docx-case-arial-small-caps-nested.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});

it("inherits small caps through unstyled spans and counted spaces without leaking into the next paragraph", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-variant="small-caps"/></style:style>
        <style:style style:name="Off" style:family="text"><style:text-properties fo:font-variant="normal"/></style:style>
      </office:automatic-styles>
      <office:body><office:text><text:p text:style-name="On">a<text:span>b<text:s text:c="2"/><text:span text:style-name="Off">c<text:span>d</text:span></text:span>e</text:span>f</text:p><text:p>g</text:p></office:text></office:body>
    </office:document-content>`)});
  assert.deepEqual(inspect(await convert(input)).map(({text, smallCaps}) => ({text, smallCaps})), [
    {text: "a", smallCaps: true}, {text: "b", smallCaps: true}, {text: " ", smallCaps: true}, {text: " ", smallCaps: true},
    {text: "c", smallCaps: false}, {text: "d", smallCaps: false}, {text: "e", smallCaps: true}, {text: "f", smallCaps: true}, {text: "g", smallCaps: false}
  ]);
});
