import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import recordedThick from "./fixtures/odt-docx-thick/expected.json" with { type: "json" };
import recordedDotted from "./fixtures/odt-docx-dotted/expected.json" with { type: "json" };
import recordedColors from "./fixtures/odt-docx-underline-color/expected.json" with { type: "json" };
import recorded from "./fixtures/odt-docx-underline/expected.json" with { type: "json" };
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
function document(body: string, family = "Arial", story = "", kind = "single", color = "font-color") {
  const underline = `style:text-underline-style="${kind === "dotted" ? "dotted" : "solid"}" style:text-underline-type="${kind === "dotted" || kind === "thick" ? "single" : kind}" style:text-underline-width="${kind === "thick" ? "bold" : "auto"}" style:text-underline-color="${color}"`;
  const styles = `<style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:style><style:style style:name="Paragraph" style:family="paragraph" style:parent-style-name="Base"><style:text-properties ${underline}/></style:style><style:style style:name="On" style:family="text"><style:text-properties ${underline}/></style:style><style:style style:name="Inherited" style:family="text" style:parent-style-name="On"/><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-style="none"/></style:style>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles><office:master-styles><style:master-page style:name="Standard">${story}</style:master-page></office:master-styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array, part: string) {
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(`word/${part}.xml`)));
  const nodes = [...elements(xml)], runs = nodes.filter(node => node.localName === "r");
  return {
    fields: nodes.filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()),
    runs: runs.map(run => {
      const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
      return {text: [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join(""),
        underline: attribute(properties.find(node => node.localName === "u"), "val"),
        bold: properties.some(node => node.localName === "b" && !["0", "false", "off"].includes(attribute(node, "val") ?? "")),
        underlineColor: attribute(properties.find(node => node.localName === "u"), "color"),
        size: attribute(properties.find(node => node.localName === "sz"), "val"),
        color: attribute(properties.find(node => node.localName === "color"), "val"),
        family: attribute(properties.find(node => node.localName === "rFonts"), "ascii")};
    })
  };
}
async function convert(input: Uint8Array, route: "command" | "file" | "map" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]);
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  const io = {stdout: {async write() {}}, stderr: {async write() {}}};
  const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(files.get("/input.odt"), input);
  return route === "map" ? files.get("/input.docx")! : readFuseFile(fs, "/input.docx");
}
// Recorded LibreOffice WASM 2.7.2 exports retain single/double/dotted/thick/none in all three fonts.
for (const kind of ["single", "double", "dotted", "thick"]) {
  for (const family of ["Arial", "Times New Roman", "Courier New"]) {
    for (const mode of ["span", "paragraph", "inherited", "nested"] as const) it(`retains ${family} ${mode} ${kind} underline in DOCX`, async () => {
      const body = mode === "paragraph" ? '<text:p text:style-name="Paragraph">ABC</text:p>' : mode === "nested" ? '<text:p text:style-name="Paragraph"><text:span>A<text:span text:style-name="Off">B</text:span>C</text:span></text:p>' : `<text:p text:style-name="Base">A<text:span text:style-name="${mode === "inherited" ? "Inherited" : "On"}">B</text:span>C</text:p>`;
      const {runs} = inspect(await convert(document(body, family, "", kind)), "document");
      assert.equal(runs.map(run => run.text).join(""), "ABC");
      assert.deepEqual(runs.flatMap(run => [...run.text].map(() => run.underline)), mode === "paragraph" ? [kind, kind, kind] : mode === "nested" ? [kind, "none", kind] : [undefined, kind, undefined]);
      for (const run of runs) assert.deepEqual([run.family, run.size, run.color], [family, "36", "3466A3"]);
    });
  }
  for (const part of ["document", "header1", "footer1"]) it(`retains implicit/named hyperlinks and nested resets in ${part} (${kind})`, async () => {
    const body = '<text:p text:style-name="Base">A<text:a xlink:href="https://example.com">B<text:span text:style-name="Off">C</text:span>D</text:a>E<text:a xlink:href="https://example.com" text:style-name="Inherited">F</text:a><text:a xlink:href="https://example.com" text:style-name="Off">G</text:a>H</text:p>';
    const story = part === "document" ? "" : `<style:${part === "header1" ? "header" : "footer"}>${body}</style:${part === "header1" ? "header" : "footer"}>`;
    const {runs} = inspect(await convert(document(body, "Arial", story, kind)), part);
    assert.equal(runs.map(run => run.text).join("").trim(), "ABCDEFGH");
    assert.deepEqual(runs.flatMap(run => [...run.text.trim()].map(() => run.underline === "none" ? undefined : run.underline)), [undefined, "single", undefined, "single", undefined, kind, undefined, undefined]);
  });
  for (const story of ["header", "footer"] as const) {
    for (const scope of ["span", "paragraph"] as const) it(`retains ${story} ${scope} ${kind} underline on live fields, literals and resets`, async () => {
      const fields = '<text:page-number>99</text:page-number>' + (story === "footer" ? '<text:page-count>99</text:page-count>' : "");
      const text = `A<text:span>${fields}</text:span><text:span text:style-name="Off">B</text:span>C`;
      const body = scope === "paragraph" ? `<text:p text:style-name="Paragraph">${text}</text:p>` : `<text:p text:style-name="Base"><text:span text:style-name="Inherited">${text}</text:span>D</text:p>`;
      const {runs, fields: instructions} = inspect(await convert(document('<text:p>Body</text:p>', "Arial", `<style:${story}>${body}</style:${story}>`, kind)), `${story}1`);
      assert.deepEqual(instructions, story === "footer" ? ["PAGE", "NUMPAGES"] : ["PAGE"]);
      assert.deepEqual(runs.map(run => run.underline), [kind, kind, ...(story === "footer" ? [kind] : []), "none", kind, ...(scope === "span" ? ["none"] : [])]);
    });
  }
  for (const route of ["file", "map"] as const) it(`preserves ${kind} underline through the ${route} API`, async () => {
    const {runs} = inspect(await convert(document('<text:p text:style-name="Paragraph">ABC</text:p>', "Arial", "", kind, "#D22B2B"), route), "document");
    assert.equal(runs[0]?.underline, kind);
    assert.equal(runs[0]?.underlineColor, "D22B2B");
  });
  for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on ${kind} underlined DOCX ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document('<text:p text:style-name="Paragraph">ABC</text:p>', "Arial", "", kind, "#D22B2B"), previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  });
}

// These input bytes and per-character/field states come from recorded
// @matbee/libreoffice-converter 2.7.2 WASM exports, not a live reference tool.
for (const sample of recorded) it(`matches recorded DOCX underline for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-underline/${sample.file}`, import.meta.url)));
  const output = await convert(input);
  for (const expected of sample.parts) {
    const {runs, fields} = inspect(output, expected.part);
    assert.equal(runs.map(run => run.text).join(""), expected.text);
    assert.equal(runs.flatMap(run => [...run.text].map(() => run.underline === "double" ? "2" : run.underline === "single" ? "1" : "0")).join(""), expected.underline);
    assert.deepEqual(fields, expected.fields);
    assert.deepEqual(runs.filter(run => !run.text).map(run => run.underline === "single"), expected.fieldUnderline);
  }
});

// Original ODT inputs and resolved run properties from LibreOffice WASM 2.7.2.
// Word-only ODT underlines export as continuous lines in that reference.
for (const sample of recordedColors) it(`matches recorded DOCX underline colors for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-underline-color/${sample.file}`, import.meta.url)));
  const {runs} = inspect(await convert(input), "document");
  assert.equal(runs.map(run => run.text).join(""), "AA BB CC DD");
  assert.deepEqual(runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline ?? "none", underlineColor: run.underline === "none" ? null : run.underlineColor ?? null}))),
    sample.runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline, underlineColor: run.underlineColor}))));
  for (const run of runs) assert.deepEqual([run.family, run.size, run.color], [sample.family, "36", "3466A3"]);
});

it("retains explicit black underline color on counted spaces", async () => {
  const {runs} = inspect(await convert(document('<text:p text:style-name="Paragraph">A<text:s text:c="3"/>B</text:p>', "Arial", "", "single", "#000000")), "document");
  assert.equal(runs.map(run => run.text).join(""), "A   B");
  for (const run of runs) assert.deepEqual([run.underline, run.underlineColor, run.color], ["single", "000000", "3466A3"]);
});

// Exact ODT inputs and resolved run/style underlines recorded from
// @matbee/libreoffice-converter 2.7.2, including the corresponding plain controls.
for (const sample of recordedDotted) it(`matches recorded DOCX dotted underline for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-dotted/${sample.file}`, import.meta.url)));
  const {runs} = inspect(await convert(input), "document");
  assert.equal(runs.map(run => run.text).join(""), "AAAA BBBB CCCC");
  assert.deepEqual(runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline ?? "none"}))),
    sample.runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline}))));
  for (const run of runs) assert.deepEqual([run.family, run.size, run.color], [sample.family, "36", "3466A3"]);
});

// Exact ODT inputs and resolved run/style underlines from LibreOffice WASM 2.7.2.
// Bold underline width changes the decoration, never the glyph weight.
for (const sample of recordedThick) it(`matches recorded DOCX thick underline for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-thick/${sample.file}`, import.meta.url)));
  const {runs} = inspect(await convert(input), "document");
  assert.equal(runs.map(run => run.text).join(""), "AAAA BBBB CCCC");
  assert.deepEqual(runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline ?? "none"}))),
    sample.runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline}))));
  for (const run of runs) assert.deepEqual([run.family, run.size, run.color, run.bold], [sample.family, "36", "3466A3", false]);
});
