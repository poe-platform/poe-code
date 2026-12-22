import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-page-break/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...content, ...elements(parseXml(decode(parts.get("styles.xml"))))];
  for (const node of styles) for (const attribute of ["style-name", "master-page-name", "page-layout-name"]) {
    const name = attr(node, attribute);
    if (name) assert.ok(styles.some(style => attr(style, "name") === name), name);
  }
  for (const node of elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))) {
    const path = attr(node, "full-path");
    if (path && path !== "/") assert.ok(parts.has(path), path);
  }
  return content.filter(node => node.localName === "p").map(node => {
    const style = content.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"));
    return {text: text(node), page: style?.children.some(properties => attr(properties, "break-before") === "page") ?? false};
  });
}
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (text: string) => `<w:p>${text}</w:p>`;
const pageBreak = '<w:r><w:br w:type="page"/></w:r>';
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

// The recorded LibreOffice WASM 2.7.2 exports put the break on the following text,
// whose second-page baselines are 83.25pt (literal) and 82.30pt (equal sections).
for (const [name, expected] of [
  ["literal-plain-1", [{text: "Sheet 1: 99 done", page: false}]],
  ["literal-plain-2", [{text: "Sheet 1: 99 done", page: false}, {text: "", page: false}, {text: "Sheet 2: 99 done", page: true}]],
  ["section-single", [{text: "First section", page: false}, {text: "", page: false}, {text: "Second section", page: false}]],
  ["section-equal", [{text: "First section", page: false}, {text: "", page: false}, {text: "Second section", page: true}]]
] as const) it(`exports ${name} without a blank line on the new page`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected);
  assert.deepEqual(input, original);
});

for (const [name, body, expected] of [
  ["inline text", paragraph(run("Before") + pageBreak + run("After")), [["Before", false], ["After", true]]],
  ["blank before", paragraph(run("Before")) + "<w:p/>" + paragraph(pageBreak) + paragraph(run("After")), [["Before", false], ["", false], ["", false], ["After", true]]],
  ["blank after", paragraph(run("Before")) + paragraph(pageBreak) + "<w:p/>" + paragraph(run("After")), [["Before", false], ["", false], ["", true], ["After", false]]],
  ["leading break", paragraph(pageBreak + run("After")), [["", false], ["After", true]]],
  ["trailing break", paragraph(run("Before") + pageBreak), [["Before", false], ["", true]]],
  ["consecutive breaks", paragraph(run("Before") + pageBreak + pageBreak + run("After")), [["Before", false], ["After", true]]],
  ["leading consecutive breaks", paragraph(pageBreak + pageBreak + run("After")), [["", false], ["After", true]]],
  ["paragraph break before", paragraph(run("Before")) + paragraph('<w:pPr><w:pageBreakBefore/></w:pPr>' + run("After")), [["Before", false], ["After", true]]],
  ["overlapping break before", paragraph(run("Before") + pageBreak) + paragraph('<w:pPr><w:pageBreakBefore/></w:pPr>' + run("After")), [["Before", false], ["After", true]]],
  ["leading paragraph break before", paragraph('<w:pPr><w:pageBreakBefore/></w:pPr>' + run("After")), [["After", true]]],
  ["blank paragraph break before", paragraph(run("Before")) + paragraph('<w:pPr><w:pageBreakBefore/></w:pPr>') + paragraph(run("After")), [["Before", false], ["", true], ["After", false]]]
] as const) it(`preserves ${name}`, async () => {
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(p => [p.text, p.page]), expected);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`preserves page breaks and atomic output through ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("literal-plain-2"), saved = encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const pending = mode === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr
    }) : runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, stdout, stderr
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")), [{text: "Sheet 1: 99 done", page: false}, {text: "", page: false}, {text: "Sheet 2: 99 done", page: true}]);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("applies a pending break to a following table without inserting a paragraph", async () => {
  const input = document(paragraph(run("Before") + pageBreak) + '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>' + paragraph(run("Cell")) + '</w:tc></w:tr></w:tbl>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.deepEqual(inspect(output).map(p => p.text), ["Before", "Cell"]);
  const content = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  const table = content.find(node => node.localName === "table")!;
  const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(table, "style-name"))!;
  assert.equal(attr(style.children[0]!, "break-before"), "page");
});
