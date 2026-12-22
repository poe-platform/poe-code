import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(story: string, kind: string, family = "Arial", defaults = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults}
      <style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:style>
      <style:style style:name="Italic" style:family="paragraph" style:parent-style-name="Base"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Italic"/>
      <style:style style:name="On" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="Inherited" style:family="text" style:parent-style-name="On"/>
      <style:style style:name="Normal" style:family="text" style:parent-style-name="On"><style:text-properties fo:font-style="normal"/></style:style>
      </office:styles><office:master-styles><style:master-page style:name="Standard"><style:${kind}>${story}</style:${kind}></style:master-page></office:master-styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function inspect(bytes: Uint8Array, part: string) {
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(`word/${part}.xml`))))];
  return {
    fields: nodes.filter(node => node.localName === "fldSimple").map(node => attr(node, "instr")?.trim()),
    runs: nodes.filter(node => node.localName === "r").map(run => {
      const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
      return {text: [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join(""),
        italic: attr(properties.find(node => node.localName === "i"), "val"),
        size: attr(properties.find(node => node.localName === "sz"), "val"),
        color: attr(properties.find(node => node.localName === "color"), "val"),
        family: attr(properties.find(node => node.localName === "rFonts"), "ascii")};
    })
  };
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports: paragraph mode
// italicizes First/Last with an explicit normal Middle; span mode only Middle.
// The same scopes apply to Arial, Times New Roman and Courier New in both stories.
for (const kind of ["header", "footer"]) for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["paragraph", "span", "control"] as const) it(`retains ${family} ${kind} italic ${mode} scopes`, async () => {
  const story = `<text:p text:style-name="${mode === "paragraph" ? "Child" : "Base"}">First <text:span text:style-name="${mode === "span" ? "Inherited" : "Normal"}">Middle</text:span> Last</text:p>`;
  const output = await convert(document(story, kind, family)), {runs} = inspect(output, `${kind}1`);
  const expected = [["First ", mode === "paragraph"], ["Middle", mode === "span"], [" Last", mode === "paragraph"]] as const;
  assert.deepEqual(runs.flatMap(run => [...run.text].map(text => [text, run.italic])), expected.flatMap(([text, italic]) => [...text].map(text => [text, italic ? "1" : "0"])));
  for (const run of runs) assert.deepEqual([run.family, run.size, run.color], [family, "36", "3466A3"]);
  assert.deepEqual(inspect(output, "document").runs.map(run => run.text), ["Body"]);
});

// Recorded WASM PAGE/NUMPAGES result runs retain the same posture as literals.
for (const kind of ["header", "footer"]) for (const scope of ["paragraph", "span", "control"] as const)
it(`preserves live ${kind} fields, nested resets and restored ${scope} italic`, async () => {
  const fields = '<text:page-number>99</text:page-number>' + (kind === "footer" ? '<text:page-count>99</text:page-count>' : "");
  const text = `First${fields}<text:span text:style-name="Normal">Reset${fields}<text:span>Plain</text:span></text:span>After${fields}`;
  const story = scope === "span" ? `<text:p text:style-name="Base"><text:span text:style-name="Inherited">${text}</text:span>Last${fields}</text:p>` : `<text:p text:style-name="${scope === "paragraph" ? "Child" : "Base"}">${text}</text:p>`;
  const {runs, fields: instructions} = inspect(await convert(document(story, kind)), `${kind}1`);
  const on = scope === "control" ? "0" : "1";
  const placeholders = kind === "footer" ? "##" : "#";
  const expected = [[`First${placeholders}`, on], [`Reset${placeholders}Plain`, "0"], [`After${placeholders}`, on], ...(scope === "span" ? [[`Last${placeholders}`, "0"]] : [])];
  assert.deepEqual(runs.flatMap(run => [...(run.text || "#")].map(text => [text, run.italic])), expected.flatMap(([text, italic]) => [...text!].map(text => [text, italic])));
  assert.equal(runs.map(run => run.text).join(""), `FirstResetPlainAfter${scope === "span" ? "Last" : ""}`);
  assert.deepEqual(instructions, Array.from({length: scope === "span" ? 4 : 3}, () => kind === "footer" ? ["PAGE", "NUMPAGES"] : ["PAGE"]).flat());
});

it("retains default italic across empty spans and explicit normal fields", async () => {
  const story = '<text:p>A<text:span text:style-name="Normal"/>B<text:span text:style-name="Normal">C<text:page-number>99</text:page-number></text:span>D</text:p>';
  const output = await convert(document(story, "header", "Arial", '<style:default-style style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:default-style>'));
  assert.deepEqual(inspect(output, "header1").runs.map(run => [run.text, run.italic]), [["AB", "1"], ["C", "0"], ["", "0"], ["D", "1"]]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves italic story input and destination on ${mode}`, async () => {
  const input = document('<text:p text:style-name="Child">Italic<text:page-count>99</text:page-count></text:p>', "footer"), previous = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(), 0);}}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  } finally {await fs.destroy();}
});
