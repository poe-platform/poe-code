import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function input(start: number | undefined, complex = false, leading = "") {
  const field = complex
    ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>99</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : '<w:fldSimple w:instr=" PAGE "><w:r><w:t>99</w:t></w:r></w:fldSimple>';
  const paragraph = `<w:p><w:r><w:t>Page </w:t></w:r>${field}<w:r><w:t> end</w:t></w:r></w:p>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${leading}${paragraph}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${paragraph}<w:sectPr>${start === undefined ? "" : `<w:pgNumType w:start="${start}"/>`}</w:sectPr></w:body></w:document>`)});
}
function inspect(output: Uint8Array, start: number | undefined, paragraphs = 3) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const offsets = nodes.filter(node => attr(node, "page-number") !== undefined);
  assert.deepEqual(offsets.map(node => attr(node, "page-number")), start === undefined ? [] : [String(start)]);
  const first = nodes.find(node => node.localName === "p" || node.localName === "table")!;
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(first, "style-name"))!;
  if (start !== undefined) {
    assert.ok(style.children.includes(offsets[0]!));
    assert.ok(attr(style, "master-page-name"));
  }
  const fields = nodes.filter(node => node.localName === "page-number");
  assert.equal(fields.length, 2);
  for (const field of fields) {
    assert.equal(attr(field, "select-page"), "current");
    assert.equal(attr(field, "page-adjust"), undefined);
  }
  assert.equal(nodes.filter(node => node.localName === "p").length, paragraphs);
}

// Recorded LibreOffice WASM 2.7.2 exports use a paragraph page-number of 5;
// live PAGE fields display 5 and 6. Explicit zero displays 0 and 1; unset displays 1 and 2.
for (const complex of [false, true]) for (const start of [undefined, 0, 1, 5, 42]) it(`retains start ${start} for ${complex ? "complex" : "simple"} PAGE fields once`, async () => {
  const source = input(start, complex), saved = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, start);
  assert.deepEqual(source, saved);
});

for (const start of [0, 5]) for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`preserves page starts and atomic output through ${mode} with start ${start}`, async () => {
  const fs = createMemoryFuseFileSystem(), source = input(start), saved = encode("previous");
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
      inspect(await readFuseFile(fs, "/source.odt"), start);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const [name, leading] of [
  ["blank paragraph", "<w:p/>"],
  ["leading hard break", '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'],
  ["table", '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>']
]) it(`applies the start once with a leading ${name}`, async () => {
  const files = new Map([["/source.docx", input(5, false, leading)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, 5, 4);
});
