import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
function document(body: string, family = "Arial", story = "", kind = "single") {
  const strike = `style:text-line-through-style="solid" style:text-line-through-type="${kind}" style:text-line-through-width="auto"`;
  const styles = `<style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:style><style:style style:name="Paragraph" style:family="paragraph" style:parent-style-name="Base"><style:text-properties ${strike}/></style:style><style:style style:name="On" style:family="text"><style:text-properties ${strike}/></style:style><style:style style:name="Inherited" style:family="text" style:parent-style-name="On"/><style:style style:name="Off" style:family="text"><style:text-properties style:text-line-through-style="none"/></style:style>`;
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
        strike: properties.find(node => node.localName === "strike") ? attribute(properties.find(node => node.localName === "strike"), "val") ?? "1" : undefined,
        doubleStrike: properties.find(node => node.localName === "dstrike") ? attribute(properties.find(node => node.localName === "dstrike"), "val") ?? "1" : undefined,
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
// Recorded LibreOffice WASM 2.7.2 exports enable w:strike/w:dstrike and clear both
// w:strike/w:dstrike for explicit resets in all three fonts.
for (const strike of ["single", "double"]) for (const part of ["document", "header1", "footer1"]) for (const family of ["Arial", "Times New Roman", "Courier New"]) {
  for (const mode of ["span", "paragraph", "inherited", "nested"] as const) it(`retains ${family} ${mode} ${strike} strike in DOCX ${part}`, async () => {
    const body = mode === "paragraph" ? '<text:p text:style-name="Paragraph">ABC</text:p>' : mode === "nested" ? '<text:p text:style-name="Paragraph">A<text:span text:style-name="Off">B</text:span><text:span>C</text:span></text:p>' : `<text:p text:style-name="Base">A<text:span text:style-name="${mode === "inherited" ? "Inherited" : "On"}">B</text:span>C</text:p>`;
    const kind = part === "header1" ? "header" : "footer";
    const {runs} = inspect(await convert(document(body, family, part === "document" ? "" : `<style:${kind}>${body}</style:${kind}>`, strike)), part);
    assert.equal(runs.map(run => run.text).join("").trim(), "ABC");
    assert.deepEqual(runs.flatMap(run => [...run.text.trim()].map(() => (strike === "double" ? run.doubleStrike : run.strike) === "1")), mode === "paragraph" ? [true, true, true] : mode === "nested" ? [true, false, true] : [false, true, false]);
    assert.ok(runs.every(run => (strike === "double" ? run.strike : run.doubleStrike) !== "1"));
    if (mode === "nested") assert.equal(runs.find(run => run.text === "B")?.strike, "0");
    for (const run of runs.filter(run => run.strike === "0")) assert.equal(run.doubleStrike, "0");
    for (const run of runs) assert.deepEqual([run.family, run.size, run.color], [family, "36", "3466A3"]);
  });
}
for (const strike of ["single", "double"]) for (const kind of ["header", "footer"] as const) {
  for (const scope of ["span", "paragraph"] as const) it(`retains ${kind} ${scope} ${strike} strike on live fields, literals and resets`, async () => {
    const fields = '<text:page-number>99</text:page-number>' + (kind === "footer" ? '<text:page-count>99</text:page-count>' : "");
    const text = `A${fields}<text:span text:style-name="Off">B${fields}</text:span>C${fields}`;
    const body = scope === "paragraph" ? `<text:p text:style-name="Paragraph">${text}</text:p>` : `<text:p text:style-name="Base"><text:span text:style-name="Inherited">${text}</text:span>D</text:p>`;
    const {runs, fields: instructions} = inspect(await convert(document('<text:p>Body</text:p>', "Arial", `<style:${kind}>${body}</style:${kind}>`, strike)), `${kind}1`);
    for (const run of runs.filter(run => run.text === "B")) assert.equal(run.doubleStrike, "0");
    assert.deepEqual(instructions, Array.from({length: 3}, () => kind === "footer" ? ["PAGE", "NUMPAGES"] : ["PAGE"]).flat());
    assert.deepEqual(runs.map(run => strike === "double" ? run.doubleStrike : run.strike), ["1", "1", ...(kind === "footer" ? ["1"] : []), "0", "0", ...(kind === "footer" ? ["0"] : []), "1", "1", ...(kind === "footer" ? ["1"] : []), ...(scope === "span" ? ["0"] : [])]);
  });
}
for (const part of ["document", "header1", "footer1"]) it(`keeps plain and explicit-off ${part} text unmarked`, async () => {
  const body = '<text:p text:style-name="Base">A<text:span text:style-name="Off">B</text:span>C</text:p>';
  const kind = part === "header1" ? "header" : "footer";
  const {runs} = inspect(await convert(document(body, "Arial", part === "document" ? "" : `<style:${kind}>${body}</style:${kind}>`)), part);
  assert.equal(runs.map(run => run.text).join("").trim(), "ABC");
  assert.ok(runs.every(run => run.strike !== "1" && run.doubleStrike !== "1"));
  assert.equal(runs.find(run => run.text.includes("B"))?.strike, "0");
  assert.equal(runs.find(run => run.text.includes("B"))?.doubleStrike, "0");
});
for (const route of ["file", "map"] as const) it(`preserves double strike through the ${route} API`, async () => {
  const {runs} = inspect(await convert(document('<text:p text:style-name="Paragraph">ABC</text:p>', "Arial", "", "double"), route), "document");
  assert.equal(runs[0]?.doubleStrike, "1");
});
for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on double-struck DOCX ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Paragraph">ABC</text:p>', "Arial", "", "double"), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});
