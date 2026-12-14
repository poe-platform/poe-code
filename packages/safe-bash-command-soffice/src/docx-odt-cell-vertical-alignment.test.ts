import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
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

function fixture() {
  const cell = (label: string, alignment = "", merge = "") => `<w:tc><w:tcPr>${alignment ? `<w:vAlign w:val="${alignment}"/>` : ""}${merge}</w:tcPr><w:p><w:r><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:top w:w="40"/><w:bottom w:w="60"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array.from({length: 4}, () => '<w:gridCol w:w="1200"/>').join("")}</w:tblGrid>
    <w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr>${cell("Unset")}${cell("Top", "top")}${cell("Center", "center")}${cell("Bottom", "bottom")}</w:tr>
    <w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr>${cell("Horizontal", "center", '<w:gridSpan w:val="2"/>')}${cell("Vertical", "bottom", '<w:vMerge w:val="restart"/>')}${cell("Neighbor")}</w:tr>
    <w:tr>${cell("Left", "top")}${cell("Middle", "center")}${cell("", "", '<w:vMerge/>')}${cell("Right", "bottom")}</w:tr>
  </w:tbl></w:body></w:document>`)});
}
function verify(output: Uint8Array) {
  const {content, cells, properties, padding} = inspect(output);
  assert.deepEqual(properties.map(p => attr(p, "vertical-align")), ["top", "top", "middle", "bottom", "middle", "bottom", "top", "top", "middle", "bottom"]);
  assert.deepEqual(cells.map(c => [...elements(c)].map(n => n.text).join("")), ["Unset", "Top", "Center", "Bottom", "Horizontal", "Vertical", "Neighbor", "Left", "Middle", "Right"]);
  assert.deepEqual(padding.map(p => [p[0], p[2]]), Array.from({length: 10}, () => ["2pt", "3pt"]));
  assert.equal(attr(cells[4]!, "number-columns-spanned"), "2");
  assert.equal(attr(cells[5]!, "number-rows-spanned"), "2");
  assert.equal(content.filter(n => n.localName === "covered-table-cell").length, 2);
  assert.deepEqual(content.filter(n => n.localName === "table-row-properties").map(n => attr(n, "row-height")), ["40pt", "80pt"]);
}
it("retains per-cell vertical alignment, merged geometry, padding and neighboring text", async () => {
  const input = fixture(), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!);
  assert.deepEqual(input, original);
});

for (const route of ["file", "command"] as const) it(`preserves cell vertical alignment through the ${route} route with bounded publication`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture();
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
    verify(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves aligned source and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture(), saved = encode("previous");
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

// Recorded LibreOffice WASM 2.7.2 property-only proofs use middle for center.
// The twelve supplied controls retain their row heights and zero cell padding.
for (const merged of [0, 1]) for (const height of [800, 1600]) for (const alignment of ["top", "center", "bottom"]) {
  it(`preserves supplied ${alignment}, ${height / 20}pt, merged=${merged} control`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-vertical-alignment/odt-cell-valign-${merged}-${height}-${alignment}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {content, cells, properties, padding} = inspect(files.get("/source.odt")!);
    assert.equal(cells.length, merged ? 7 : 8);
    assert.ok(properties.every(p => attr(p, "vertical-align") === (alignment === "center" ? "middle" : alignment)));
    assert.ok(padding.every(edges => edges.every(edge => edge === "0pt")));
    assert.ok(content.filter(n => n.localName === "table-row-properties").every(n => attr(n, "row-height") === `${height / 20}pt`));
    assert.equal(content.filter(n => n.localName === "table-row").length, 4);
    assert.equal(content.filter(n => n.localName === "covered-table-cell").length, merged);
    assert.deepEqual(input, original);
  });
}
