import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/odt-docx-break-size/recorded.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const size = (properties: XmlElement | undefined) => Number(child(properties, "sz")?.attributes.find(a => a.localName === "val")?.value) / 2;
const paragraphs = (bytes: Uint8Array) => child(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml"))), "body")!.children.filter(n => n.localName === "p");
async function convert(input: Uint8Array, inputFormat = "odt", outputFormat = "docx", route = "command", failure?: "limit" | "cancel") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), handles = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const result = await backing.createAnonymous!(...args); handles.add(result.fh); return result;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, `/input.${inputFormat}`, input);
    await writeFuseFile(backing, `/input.${outputFormat}`, previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(); yield bytes;}
      })(), options);
    }
    const args = ["--headless", "--convert-to", outputFormat, `/input.${inputFormat}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const limits = failure === "limit" ? {maxOutputBytes: 1} : {};
    const execute = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else assert.equal((await execute()).exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, `/input.${inputFormat}`), input);
    assert.equal(handles.size, 0);
    const output = await readFuseFile(backing, `/input.${outputFormat}`);
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await backing.destroy();}
}

// Exact ODT inputs and DOCX sizes/PDF origins recorded with Matbee 2.7.2 WASM.
// Visible runs inherit 12pt in the reference; breaks store their size directly.
for (const sample of recorded.cases) it(`retains recorded hard-break sizes: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-break-size/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const output = await convert(input), actual = paragraphs(output);
  assert.deepEqual(actual.map(p => p.children.filter(n => n.localName === "r").map(run => ({
    text: child(run, "br") ? "\n" : child(run, "t")?.text ?? "", size: size(child(run, "rPr"))
  }))), sample.paragraphs);
  assert.deepEqual(actual.map(p => size(child(child(p, "pPr"), "rPr"))), [12, 12, 12]);

  if (sample.place !== "leading" && sample.place !== "consecutive") return;
  // The independently retained break family must survive the size correction.
  const pdf = PdfDocument.load(await convert(output, "docx", "pdf"));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.spans.map(s => s.text).join(""));
  let offset = 0;
  for (const span of sample.spans) for (const [index] of [...span.text].entries()) {
    const glyph = glyphs[offset++]!;
    assert.equal(glyph.fontSize, span.size);
    assert.ok(Math.abs(glyph.matrix[4] - span.origin[0]! - index * 7.2) < 0.01, `X ${glyph.matrix[4]} vs ${span.origin[0]! + index * 7.2}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - span.origin[1]!) < 0.01, `Y ${page.height - glyph.baselineY} vs ${span.origin[1]}`);
  }
});

const inherited = createStoredZipArchive({
  "styles.xml": encode('<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:default-style><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style><style:style style:name="Big" style:family="text"><style:text-properties fo:font-size="36pt"/></style:style></office:styles></office:document-styles>'),
  "content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/><style:style style:name="Inherited" style:family="text" style:parent-style-name="Big"/><style:style style:name="Override" style:family="text" style:parent-style-name="Big"><style:text-properties fo:font-size="17.5pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Child"><text:line-break/><text:span text:style-name="Inherited"><text:span><text:line-break></text:line-break></text:span><text:span text:style-name="Override"><text:line-break/></text:span><text:line-break/></text:span><text:line-break/>A</text:p><text:p><text:line-break/>Reset</text:p><text:p><text:span text:style-name="Big"><text:line-break/></text:span></text:p></office:text></office:body></office:document-content>')
});
it("inherits break sizes through named and nested styles, restores scopes, and keeps paragraph marks independent", async () => {
  const actual = paragraphs(await convert(inherited, "odt", "docx", "file"));
  assert.deepEqual(actual.map(p => p.children.filter(r => child(r, "br")).map(r => size(child(r, "rPr")))), [[24, 36, 17.5, 36, 24], [12], [36]]);
  assert.deepEqual(actual.map(p => size(child(child(p, "pPr"), "rPr"))), [24, 12, 12]);
});
for (const failure of ["limit", "cancel"] as const) it(`keeps hard-break source and previous output on ${failure}`, async () => {
  await convert(inherited, "odt", "docx", "file", failure);
});
