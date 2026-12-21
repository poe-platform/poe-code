import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-long-dash/expected.json" with { type: "json" };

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
    assert.ok(!property("b") || ["0", "false"].includes(attribute(property("b"), "val") ?? ""), "underline width must not make glyphs bold");
    return [...text].map(text => ({text, underline: attribute(property("u"), "val") ?? "none",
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
// @matbee/libreoffice-converter 2.7.2 WASM, including both widths and plain controls.
for (const sample of recorded) it(`matches recorded DOCX long-dash underline for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-long-dash/${sample.file}`, import.meta.url)));
  const output = await convert(input);
  if (sample.file.endsWith("-nested.odt")) {
    const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
    const reset = [...elements(xml)].find(node => node.localName === "r" && [...elements(node)].some(child => child.localName === "t" && child.text === "BBBB"));
    assert.ok(reset);
    assert.equal(attribute([...elements(reset)].find(node => node.localName === "u"), "val"), "none");
  }
  assert.deepEqual(inspect(output), sample.runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline, family: sample.family, size: "36", color: "3466A3"}))));
});

for (const route of ["file", "map"] as const) it(`preserves long-dash/off/long-dash underlining through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-long-dash/odt-docx-pattern-arial-long-dash-nested.odt", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)).map(run => run.underline), [
    ...Array<string>(5).fill("dashLongHeavy"), ...Array<string>(4).fill("none"), ...Array<string>(5).fill("dashLongHeavy")
  ]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on long-dash DOCX ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-long-dash/odt-docx-pattern-arial-long-dash-nested.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});

for (const story of ["header", "footer"] as const) it(`retains long-dash ${story} text and fields around an explicit off reset`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Heavy" style:family="paragraph"><style:text-properties style:text-underline-style="long-dash" style:text-underline-width="bold"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-style="none"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:${story}><text:p text:style-name="Heavy">A<text:span text:style-name="Off">B</text:span>C<text:page-number>1</text:page-number></text:p></style:${story}></style:master-page></office:master-styles></office:document-styles>`)
  });
  const output = await convert(input);
  assert.deepEqual(inspect(output, `${story}1`).map(({text, underline}) => ({text, underline})), [
    {text: "A", underline: "dashLongHeavy"}, {text: "B", underline: "none"}, {text: "C", underline: "dashLongHeavy"}
  ]);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get(`word/${story}1.xml`)));
  const field = [...elements(xml)].find(node => node.localName === "fldSimple")!;
  assert.equal(attribute([...elements(field)].find(node => node.localName === "u"), "val"), "dashLongHeavy");
});
