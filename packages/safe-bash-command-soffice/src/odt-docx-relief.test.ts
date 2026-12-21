import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import imprintRecorded from "./fixtures/odt-docx-imprint/expected.json" with { type: "json" };
import recorded from "./fixtures/odt-docx-emboss/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array, effect = "emboss") {
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  return [...elements(document)].filter(node => node.localName === "r").flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const property = (name: string) => properties.find(node => node.localName === name);
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return [...text].map(text => ({text, family: attribute(property("rFonts"), "ascii"), size: attribute(property("sz"), "val"), color: attribute(property("color"), "val"), relief: property(effect) ? attribute(property(effect), "val") !== "0" : undefined}));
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

// Original inputs and resolved w:emboss/w:imprint values recorded with
// @matbee/libreoffice-converter 2.7.2 WASM, including inherited character styles and explicit resets.
for (const sample of recorded) it(`preserves character embossing for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-emboss/${sample.file}`, import.meta.url)));
  assert.deepEqual(inspect(await convert(input)), [...sample.text].map((text, index) => ({text, family: sample.family, size: sample.size, color: sample.color, relief: sample.emboss[index]})));
});

for (const sample of imprintRecorded) it(`preserves character engraving for ${sample.file}`, async () => {
  const directory = sample.file.includes("-normal-") ? "odt-docx-emboss" : "odt-docx-imprint";
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${sample.file}`, import.meta.url)));
  const output = await convert(input);
  assert.deepEqual(inspect(output, "imprint"), [...sample.text].map((text, index) => ({text, family: sample.family, size: sample.size, color: sample.color, relief: sample.imprint[index]})));
  assert.ok(inspect(output).every(run => run.relief !== true));
});

for (const route of ["file", "map"] as const) it(`restores engraving after a reset through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-imprint/odt-docx-text-effect-arial-imprint-nested.odt", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route), "imprint").map(run => run.relief), [true, false, true]);
});

for (const route of ["file", "map"] as const) it(`restores character embossing after an explicit disabled reset through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-emboss/odt-docx-text-effect-arial-emboss-nested.odt", import.meta.url)));
  const output = await convert(input, route);
  assert.deepEqual(inspect(output).map(run => run.relief), [true, false, true]);
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
  assert.deepEqual([...elements(document)].filter(node => node.localName === "emboss").map(node => attribute(node, "val")), [undefined, "0", undefined]);
});

for (const effect of ["emboss", "imprint"]) for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on ${effect} DOCX ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-${effect}/odt-docx-text-effect-arial-${effect}-nested.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});

it("keeps absent embossing distinct from explicit resets across spans, spaces and paragraphs", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
    <office:automatic-styles>
      <style:style style:name="On" style:family="text"><style:text-properties style:font-relief="embossed"/></style:style>
      <style:style style:name="Off" style:family="text"><style:text-properties style:font-relief="none"/></style:style>
    </office:automatic-styles>
    <office:body><office:text><text:p>A<text:span text:style-name="On">B<text:span text:style-name="Off">C</text:span><text:span text:style-name="Off"/><text:s/>D</text:span>E</text:p><text:p>F</text:p></office:text></office:body>
  </office:document-content>`)});
  const runs = inspect(await convert(input));
  assert.equal(runs.map(run => run.text).join(""), "ABC DEF");
  assert.deepEqual(runs.map(run => run.relief), [undefined, true, false, true, true, undefined, undefined]);
});

it("restores engraved and embossed directions independently through nested spans", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
    <office:automatic-styles>
      <style:style style:name="Engraved" style:family="text"><style:text-properties style:font-relief="engraved" fo:font-size="18pt"/></style:style>
      <style:style style:name="Embossed" style:family="text"><style:text-properties style:font-relief="embossed" fo:font-size="12pt"/></style:style>
      <style:style style:name="Off" style:family="text"><style:text-properties style:font-relief="none"/></style:style>
    </office:automatic-styles>
    <office:body><office:text><text:p><text:span text:style-name="Engraved">A<text:span text:style-name="Embossed">B<text:span text:style-name="Engraved">C</text:span>D</text:span><text:span text:style-name="Off">E</text:span><text:span text:style-name="Off"/><text:span><text:s/>F</text:span></text:span>G</text:p><text:p>H</text:p></office:text></office:body>
  </office:document-content>`)});
  const output = await convert(input), runs = inspect(output, "imprint");
  assert.equal(runs.map(run => run.text).join(""), "ABCDE FGH");
  assert.deepEqual(runs.map(run => run.relief), [true, false, true, false, false, true, true, undefined, undefined]);
  assert.deepEqual(inspect(output).map(run => run.relief), [false, true, false, true, false, false, false, undefined, undefined]);
  assert.deepEqual(runs.map(run => run.size), ["36", "24", "36", "24", "36", "36", "36", undefined, undefined]);
});
