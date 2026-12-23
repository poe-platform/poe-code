import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-section-restart/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-section-restart/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array, expected: typeof reference.cases[number]) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...content, ...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const paragraphs = content.filter(node => node.localName === "p");
  const starts = paragraphs.map(node => {
    const style = content.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    const start = attr(properties, "page-number");
    if (start === undefined || start === "auto") return null;
    const master = styles.find(node => node.localName === "master-page" && attr(node, "name") === attr(style, "master-page-name"));
    assert.ok(master, "each restart explicitly selects a defined master page");
    return Number(start);
  });
  assert.deepEqual(starts, expected.starts, "restart once, on the first paragraph of each section");
  assert.deepEqual([...new Set(styles.filter(node => node.localName === "page-layout-properties").map(node => attr(node, "num-format")))], expected.formats);
  // Simple and complex PAGE/NUMPAGES fields remain live in the body and stories.
  for (const scope of [paragraphs, styles.filter(node => node.localName === "header"), styles.filter(node => node.localName === "footer")]) {
    const nodes = scope.flatMap(node => [...elements(node)]);
    const pages = nodes.filter(node => node.localName === "page-number");
    const totals = nodes.filter(node => node.localName === "page-count");
    assert.ok(pages.length >= 2);
    assert.equal(pages.length, totals.length);
    for (const field of pages) {
      assert.equal(attr(field, "select-page"), "current");
      assert.equal(attr(field, "page-adjust"), undefined);
    }
  }
  assert.equal(content.filter(node => node.localName === "page-number").length, 8);
}

// Recorded WASM rereads: 1,2,1,2; 1,2,5,6; 1,2,0,1 (NUMPAGES=5);
// continuation controls: 1,2,3,4 and 7,8,9,10. Mixed formats keep i,ii,1,2 / 1,2,I,II.
for (const expected of reference.cases) it(`exports section numbering for ${expected.name}`, async () => {
  const source = fixture(expected.name), saved = source.slice(), files = new Map([["/source.docx", source]]);
  assert.equal(createHash("sha256").update(source).digest("hex"), expected.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, expected);
  assert.deepEqual(source, saved);
});

for (const type of ["nextPage", "oddPage"]) for (const leading of ["paragraph", "table", "hard break", "blank paragraph"]) it(`preserves repeated ${type} restarts with a leading ${leading}`, async () => {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const section = (format: string, start: number) => `<w:sectPr><w:type w:val="${type}"/><w:pgNumType w:fmt="${format}" w:start="${start}"/></w:sectPr>`;
  const end = (format: string, start: number) => `<w:p><w:pPr>${section(format, start)}</w:pPr><w:r><w:t>End</w:t></w:r></w:p>`;
  const first = leading === "table" ? `<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>${paragraph("Cell")}</w:tc></w:tr></w:tbl>`
    : leading === "hard break" ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : leading === "blank paragraph" ? "<w:p/>" : paragraph("Start");
  const body = paragraph("First") + end("decimal", 1) + paragraph("Second") + end("upperRoman", 5) + first + paragraph("Following") + section("upperRoman", 5);
  const source = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
  const blocks = nodes.find(node => node.localName === "text")!.children;
  const styles = blocks.map(node => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!);
  const starts = styles.map(style => style.children.map(node => attr(node, "page-number")).find(value => value !== undefined) ?? null);
  assert.deepEqual(starts, ["1", null, "5", null, "5", null]);
  assert.ok(attr(styles[2]!, "master-page-name"));
  assert.notEqual(attr(styles[0]!, "master-page-name"), attr(styles[2]!, "master-page-name"));
  assert.ok(attr(styles[4]!, "master-page-name"));
  if (type === "oddPage") assert.equal(attr(styles[4]!, "master-page-name"), attr(styles[2]!, "master-page-name"), "reuse the latest master when there is no new master definition");
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`preserves section restarts and atomic output through ${mode}`, async () => {
  const expected = reference.cases.find(row => row.name === "first-1-second-0")!;
  const fs = createMemoryFuseFileSystem(), source = fixture(expected.name), saved = new TextEncoder().encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const pending = mode === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr
    }) : runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, stdout, stderr
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0);
      inspect(await readFuseFile(fs, "/source.odt"), expected);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
