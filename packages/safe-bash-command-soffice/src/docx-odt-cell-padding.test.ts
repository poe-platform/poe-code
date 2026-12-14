import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-padding/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const header = new DataView(output.buffer, output.byteOffset);
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  for (const [name, bytes] of parts) if (name.endsWith(".xml")) parseXml(decode(bytes));
  const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const cells = content.filter(node => node.localName === "table-cell");
  const properties = cells.map(cell => content.find(node => node.localName === "style" && attr(node, "name") === attr(cell, "style-name"))!.children[0]!);
  return {content, cells, properties, padding: properties.map(style => ["top", "right", "bottom", "left"].map(side => attr(style, `padding-${side}`) ?? attr(style, "padding")))};
}

// Recorded @matbee/libreoffice-converter 2.7.2 ODT: the selected edge is
// 10pt on every cell; all other edges and the plain control are zero.
for (const name of ["margin-left", "margin-top", "plain"]) it(`preserves supplied ${name} cell padding in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {content, cells, padding} = inspect(files.get("/source.odt")!);
  assert.deepEqual(padding, Array.from({length: 8}, () => [name === "margin-top" ? "10pt" : "0pt", "0pt", "0pt", name === "margin-left" ? "10pt" : "0pt"]));
  assert.equal(attr(content.find(node => node.localName === "table-properties")!, "width"), "240pt");
  assert.equal(attr(content.find(node => node.localName === "table-properties")!, "margin-left") ?? "0pt", "0pt");
  assert.equal(content.filter(node => node.localName === "table-row").length, 4);
  assert.deepEqual(cells.map(cell => [...elements(cell)].map(node => node.text).join("")), ["R1C1", "R1C2", "R2C1", "R2C2", "R3C1", "R3C2", "R4C1", "R4C2"]);
  for (const style of content.filter(node => node.localName === "style" && attr(node, "family") === "text").flatMap(node => node.children.filter(child => child.localName === "text-properties"))) {
    assert.equal(attr(style, "font-family"), "Times New Roman"); assert.equal(attr(style, "font-size"), "12pt");
  }
});

for (const route of ["file", "command"] as const) it(`preserves cell padding through the ${route} route with bounded publication`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("margin-top");
  let chunks = 0;
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => target.publish!(parent, name, (async function* () {
        for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}
      })(), options);
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.ok(chunks);
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).padding, Array.from({length: 8}, () => ["10pt", "0pt", "0pt", "0pt"]));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("keeps inherited margins, cell overrides and borders separate from shared row and paragraph offsets", async () => {
  const margins = (top: number, right: number, bottom: number, left: number) => `<w:top w:w="${top}"/><w:right w:w="${right}"/><w:bottom w:w="${bottom}"/><w:left w:w="${left}"/>`;
  const cell = (label: string, properties = "") => `<w:tc><w:tcPr>${properties}<w:shd w:fill="FFFF00"/></w:tcPr><w:p><w:pPr><w:ind w:left="720"/><w:spacing w:before="240"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  const input = createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Base"><w:tblPr><w:tblCellMar><w:bottom w:w="60"/></w:tblCellMar></w:tblPr></w:style></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Base"/><w:tblInd w:w="360" w:type="dxa"/><w:tblCellMar><w:top w:w="40"/><w:right w:w="80"/><w:left w:w="100"/></w:tblCellMar><w:tblBorders>${["top", "right", "bottom", "left", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="16" w:color="006699"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="1600"/></w:tblGrid>
      <w:tr>${cell("Inherited")}${cell("Override", '<w:tcMar><w:top w:w="200"/><w:start w:w="0"/></w:tcMar>')}</w:tr>
      <w:tr>${cell("Zero", `<w:tcMar>${margins(0, 0, 0, 0)}</w:tcMar>`)}${cell("Uniform", `<w:tcMar>${margins(20, 20, 20, 20)}</w:tcMar>`)}</w:tr></w:tbl></w:body></w:document>`)
  });
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {padding, properties} = inspect(files.get("/source.odt")!);
  assert.deepEqual(padding, [["2pt", "4pt", "3pt", "5pt"], ["10pt", "4pt", "3pt", "0pt"], ["0pt", "0pt", "0pt", "0pt"], ["1pt", "1pt", "1pt", "1pt"]]);
  for (const style of properties) {
    assert.equal(attr(style, "background-color"), "#ffff00");
    for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(style, `border-${side}`), "2pt solid #006699");
  }
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves padded source and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("margin-left"), saved = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
