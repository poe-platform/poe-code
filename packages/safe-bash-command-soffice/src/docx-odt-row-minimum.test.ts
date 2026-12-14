import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-row-minimum.docx", import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  for (const [name, bytes] of parts) if (name.endsWith(".xml")) parseXml(decode(bytes));
  const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const rows = content.filter(node => node.localName === "table-row");
  const heights = rows.map(row => {
    const name = attr(row, "style-name");
    if (!name) return undefined;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === name);
    assert.ok(style, `row style ${name} exists`);
    assert.equal(attr(style, "family"), "table-row");
    const properties = style.children.find(node => node.localName === "table-row-properties")!;
    const height = attr(properties, "min-row-height");
    if (height !== undefined) assert.equal(attr(properties, "row-height"), undefined);
    return height;
  });
  return {content, rows, heights};
}

// @matbee/libreoffice-converter 2.7.2 records 0.5556in (40pt rounded) for
// all four rows in this supplied 4x2 DOCX; the unconstrained control has no minimum height.
it("preserves supplied minimum row heights, table geometry and text in ODT", async () => {
  const input = fixture.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, fixture);
  const {content, rows, heights} = inspect(files.get("/source.odt")!);
  assert.deepEqual(heights, ["40pt", "40pt", "40pt", "40pt"]);
  assert.deepEqual(rows.map(row => row.children.map(cell => [...elements(cell)].map(node => node.text).join(""))), [
    ["R1C1", "R1C2"], ["R2C1", "R2C2"], ["R3C1", "R3C2"], ["R4C1", "R4C2"]
  ]);
  assert.equal(attr(content.find(node => node.localName === "table-properties")!, "width"), "240pt");
  assert.deepEqual(content.filter(node => node.localName === "table-column-properties").map(node => attr(node, "column-width")), ["120pt", "119.95pt"]);
  for (const properties of content.filter(node => node.localName === "table-cell-properties")) {
    for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties, `padding-${side}`), "0pt");
  }
  // Runs explicitly use 12pt; paragraph marks inherit the document's 11pt default.
  for (const properties of content.filter(node => node.localName === "style" && attr(node, "family") === "text").flatMap(node => node.children.filter(child => child.localName === "text-properties"))) {
    assert.equal(attr(properties, "font-family"), "Times New Roman"); assert.equal(attr(properties, "font-size"), "12pt");
  }
});

it("keeps minimum heights per row, including zero and fractional points, without constraining exact or automatic rows", async () => {
  const properties = ['<w:tblHeader/><w:trHeight w:val="801" w:hRule="atLeast"/>', '', '<w:trHeight w:val="800" w:hRule="atLeast"/>', '<w:trHeight w:val="800" w:hRule="auto"/>', '<w:trHeight w:val="800"/>', '<w:trHeight w:val="0" w:hRule="atLeast"/>', '<w:trHeight w:val="800" w:hRule="exact"/>'];
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${properties.map((value, index) => `<w:tr><w:trPr>${value}</w:trPr><w:tc><w:p><w:r><w:t>Row${index}</w:t></w:r></w:p></w:tc></w:tr>`).join("")}</w:tbl></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, heights} = inspect(files.get("/source.odt")!);
  assert.deepEqual(heights, ["40.05pt", undefined, "40pt", undefined, "40pt", undefined, undefined]);
  assert.equal(content.find(node => node.localName === "table-header-rows")!.children.length, 1);
});

for (const route of ["file", "command"] as const) it(`preserves minimum row heights with bounded publication (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  let chunks = 0;
  try {
    await writeFuseFile(fs, "/source.docx", fixture); await writeFuseFile(fs, "/source.odt", encode("previous"));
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
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).heights, ["40pt", "40pt", "40pt", "40pt"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), fixture);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves minimum-height source and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", fixture); await writeFuseFile(fs, "/source.odt", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), fixture);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
