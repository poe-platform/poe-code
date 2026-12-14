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
function input(format: string | undefined, complex = false, start?: number) {
  const field = complex
    ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>99</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : '<w:fldSimple w:instr=" PAGE "><w:r><w:t>99</w:t></w:r></w:fldSimple>';
  const paragraph = `<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>${field}<w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${paragraph}<w:sectPr>${format === undefined ? "" : `<w:pgNumType w:fmt="${format}"${start === undefined ? "" : ` w:start="${start}"`}/>`}</w:sectPr></w:body></w:document>`)});
}
function inspect(output: Uint8Array, format: string, start?: number) {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const layouts = styles.filter(node => node.localName === "page-layout-properties");
  assert.deepEqual(layouts.map(node => attr(node, "num-format")), [format]);
  const alphabetic = format === "A" || format === "a";
  assert.equal(attr(layouts[0]!, "num-letter-sync"), alphabetic ? "true" : undefined);
  if (alphabetic) {
    // The recorded WASM reader needs letter-sync before num-format; reversing
    // the attributes makes the live PAGE fields blank.
    const attributes = layouts[0]!.attributes.map(attribute => attribute.localName);
    assert.ok(attributes.indexOf("num-letter-sync") < attributes.indexOf("num-format"));
  }
  assert.deepEqual(nodes.filter(node => attr(node, "page-number")).map(node => attr(node, "page-number")), start === undefined ? [] : [String(start)]);
  const fields = nodes.filter(node => node.localName === "page-number");
  assert.equal(fields.length, 2);
  for (const field of fields) {
    assert.equal(attr(field, "select-page"), "current");
    assert.equal(attr(field, "num-format"), undefined);
    assert.equal(attr(field, "page-adjust"), undefined);
  }
  assert.equal(nodes.filter(node => node.localName === "p").length, 2);
  assert.ok(decode(entries.get("content.xml")).includes("Page<text:s/>"), decode(entries.get("content.xml")));
  assert.ok(decode(entries.get("content.xml")).includes("<text:s/>end"));
}

// Recorded LibreOffice WASM ODT rereads: upperLetter at 26 yields Z/AA and
// lowerLetter at 27 yields aa/ab. The direct lowerLetter DOCX oracle instead
// yields aa/bb; that reference-internal difference is not an ODT parity claim.
for (const complex of [false, true]) for (const [format, expected, start] of [
  [undefined, "1"], ["decimal", "1"], ["lowerRoman", "i"], ["upperRoman", "I"],
  ["upperLetter", "A", 26], ["lowerLetter", "a", 27]
] as const) it(`retains section format ${format} for ${complex ? "complex" : "simple"} PAGE fields`, async () => {
  const source = input(format, complex, start), saved = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, expected, start);
  assert.deepEqual(source, saved);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`preserves section formats and atomic output through ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), source = input("upperLetter", false, 26), saved = encode("previous");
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
      inspect(await readFuseFile(fs, "/source.odt"), "A", 26);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("scopes numbered layouts to their sections and resets omitted formats to decimal", async () => {
  const formats = ["lowerRoman", "upperRoman", "upperLetter", "lowerLetter", undefined];
  const body = formats.map((format, index) => {
    const section = `<w:sectPr>${format ? `<w:pgNumType w:fmt="${format}"/>` : ""}</w:sectPr>`;
    return `<w:p><w:r><w:t>Section ${index}</w:t></w:r></w:p>${index === formats.length - 1 ? section : `<w:p><w:pPr>${section}</w:pPr></w:p>`}`;
  }).join("");
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const entries = readZipArchiveEntries(files.get("/source.odt")!);
  const styles = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  const layouts = styles.filter(node => node.localName === "page-layout-properties");
  assert.deepEqual(layouts.map(node => attr(node, "num-format")), ["i", "I", "A", "a", "1"]);
  assert.deepEqual(layouts.map(node => attr(node, "num-letter-sync")), [undefined, undefined, "true", "true", undefined]);
  const masters = styles.filter(node => node.localName === "master-page");
  assert.equal(masters.length, formats.length);
  const content = [...elements(parseXml(decode(entries.get("content.xml"))))];
  assert.deepEqual(content.filter(node => attr(node, "master-page-name")).map(node => attr(node, "master-page-name")), masters.map(node => attr(node, "name")));
});
