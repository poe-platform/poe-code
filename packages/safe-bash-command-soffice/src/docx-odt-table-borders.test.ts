import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-table-borders/${name}.docx`, import.meta.url)));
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
  const properties = (cell: XmlElement) => content.find(node => node.localName === "style" && attr(node, "name") === attr(cell, "style-name"))!.children[0]!;
  const cells = content.filter(node => node.localName === "table-cell");
  return {content, cells, properties, borders: cells.map(cell => {
    const style = properties(cell);
    return ["top", "right", "bottom", "left"].map(side => attr(style, `border-${side}`) ?? attr(style, "border") ?? "none");
  })};
}

// Recorded @matbee/libreoffice-converter 2.7.2 ODT: 2pt solid #006699,
// table:border-model="collapsing"; explicit none and nil baseline have no lines.
for (const name of ["border-single", "border-none", "plain"]) it(`preserves supplied ${name} table borders in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {content, cells, borders} = inspect(files.get("/source.odt")!);
  assert.equal(cells.length, 8);
  assert.deepEqual(borders, Array.from({length: 8}, () => Array(4).fill(name === "border-single" ? "2pt solid #006699" : "none")));
  if (name === "border-single") assert.equal(attr(content.find(node => node.localName === "table-properties")!, "border-model"), "collapsing");
  assert.equal(attr(content.find(node => node.localName === "table-properties")!, "width"), "240pt");
  assert.equal(attr(content.find(node => node.localName === "table-properties")!, "margin-left") ?? "0pt", name === "border-single" ? "1pt" : "0pt");
  assert.deepEqual(cells.map(cell => [...elements(cell)].map(node => node.text).join("")), ["R1C1", "R1C2", "R2C1", "R2C2", "R3C1", "R3C2", "R4C1", "R4C2"]);
});

for (const route of ["file", "command"] as const) it(`preserves bordered tables through the ${route} route with bounded publication`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("border-single");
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
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).borders, Array.from({length: 8}, () => Array(4).fill("2pt solid #006699")));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("keeps outer and inner edges, cell overrides, fill and horizontal spans", async () => {
  const edge = (side: string, size: number, color: string) => `<w:${side} w:val="single" w:sz="${size}" w:color="${color}"/>`;
  const cell = (label: string, properties = "") => `<w:tc><w:tcPr>${properties}<w:shd w:fill="FFFF00"/></w:tcPr><w:p><w:r><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblBorders>
    ${["top", "right", "bottom", "left"].map(side => edge(side, 16, "006699")).join("")}${edge("insideH", 8, "FF0000")}${edge("insideV", 4, "00FF00")}
    </w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="1600"/><w:gridCol w:w="1600"/></w:tblGrid>
    <w:tr>${cell("Merged", '<w:gridSpan w:val="2"/><w:tcBorders><w:top w:val="none"/><w:left w:val="nil"/></w:tcBorders>')}${cell("Right", `<w:tcBorders>${edge("right", 24, "123456")}</w:tcBorders>`)}</w:tr>
    <w:tr>${cell("Left")}${cell("Middle")}${cell("Right")}</w:tr></w:tbl></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, cells, properties, borders} = inspect(files.get("/source.odt")!);
  assert.deepEqual(borders, [
    ["none", "0.5pt solid #00FF00", "1pt solid #FF0000", "none"],
    ["2pt solid #006699", "3pt solid #123456", "1pt solid #FF0000", "0.5pt solid #00FF00"],
    ["1pt solid #FF0000", "0.5pt solid #00FF00", "2pt solid #006699", "2pt solid #006699"],
    ["1pt solid #FF0000", "0.5pt solid #00FF00", "2pt solid #006699", "0.5pt solid #00FF00"],
    ["1pt solid #FF0000", "2pt solid #006699", "2pt solid #006699", "0.5pt solid #00FF00"]
  ]);
  assert.equal(attr(cells[0]!, "number-columns-spanned"), "2");
  assert.equal(content.filter(node => node.localName === "covered-table-cell").length, 1);
  for (const cell of cells) {assert.equal(attr(properties(cell), "background-color"), "#ffff00"); assert.equal(attr(properties(cell), "padding-top"), "0pt");}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves bordered source and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("border-single"), saved = encode("previous");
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
