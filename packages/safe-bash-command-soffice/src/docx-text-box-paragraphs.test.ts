import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/docx-text-box-paragraphs/recorded.json" with {type: "json"};

async function convert(input: Uint8Array, format: "pdf" | "odt") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({
      fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", format, "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", `input.${format}`].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function text(node: XmlElement): string {
  if (node.localName === "frame" || node.localName === "custom-shape") return "";
  if (node.localName === "line-break") return "\n";
  if (node.localName === "s") return " ".repeat(Number(node.attributes.find(attr => attr.localName === "c")?.value ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function paragraphs(output: Uint8Array): string[] {
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml")));
  return [...elements(root)].filter(node => node.localName === "p").map(text);
}

// Actual WASM inputs and compact recorded expectations. Placement and editable
// frame geometry are separate: assert the box's internal structure and fonts.
for (const sample of recorded.cases) it(`retains text-box paragraphs in PDF and ODT: ${sample.name}`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-text-box-paragraphs/${sample.name}.docx`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = PdfDocument.load(await convert(input, "pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, output = glyphs.map(glyph => glyph.unicode).join("");
  for (const label of ["BEFORE", "AFTER", "BODY SECOND", ...sample.paragraphs.flatMap(value => value.split("\n"))])
    assert.equal(output.split(label).length - 1, 1, `${label}: ${output}`);
  const boxLines = new Map<number, string>();
  for (const label of sample.paragraphs.flatMap(value => value.split("\n"))) {
    const start = output.indexOf(label), run = glyphs.slice(start, start + label.length), baseline = run[0]!.baselineY;
    assert.ok(run.every(glyph => glyph.baselineY === baseline));
    if (sample.name !== "body-text") for (const glyph of run) {
      assert.equal(glyph.fontName.split("+").at(-1), recorded.font);
      assert.equal(glyph.fontSize, recorded.fontSize);
      assert.deepEqual(glyph.color, {r: recorded.color[0], g: recorded.color[1], b: recorded.color[2]});
    }
    boxLines.set(baseline, (boxLines.get(baseline) ?? "") + label);
  }
  assert.deepEqual([...boxLines.values()], sample.paragraphs.flatMap(value => value.split("\n")));
  if (boxLines.size === 2 && sample.name !== "body-text") {
    const baselines = [...boxLines.keys()];
    assert.ok(Math.abs(baselines[0]! - baselines[1]! - recorded.baselineAdvance) < 0.01);
  }
  const odt = paragraphs(await convert(input, "odt"));
  assert.deepEqual(odt.filter(value => value.startsWith("BOX")), sample.paragraphs);
  assert.equal(odt.join("").split("BODY SECOND").length - 1, 1);
});

it("keeps empty box paragraphs, adjacent runs and explicit breaks in bounded storage", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, offset: number, length: number) {
    assert.ok(length <= 16384);
    return read.call(this, offset, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, offset: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, offset, bytes);
  });
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml"><w:body><w:p><w:r><w:t>ANCHOR</w:t><w:pict><v:rect style="width:216pt;height:90pt"><v:textbox><w:txbxContent>' +
    '<w:p/><w:p><w:r><w:t xml:space="preserve">BOX </w:t></w:r><w:r><w:t>FIRST</w:t><w:br/><w:t>SOFT</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>BOX SECOND</w:t></w:r></w:p><w:p/>' +
    '</w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p><w:p><w:r><w:t>BODY</w:t></w:r></w:p></w:body></w:document>')});
  assert.deepEqual(paragraphs(await convert(input, "odt")), ["ANCHOR", "", "BOX FIRST\nSOFT", "", "BOX SECOND", "", "BODY"]);
});
