import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-before-auto/glyphs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
type Route = "sync" | "async" | "file" | "command";
async function convert(input: Uint8Array, format: "pdf" | "odt", route: Route) {
  const original = input.slice(), previous = encode("existing output"), files = new Map([["/input.docx", input], [`/input.${format}`, previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", format, "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, `/input.${format}`, previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", `input.${format}`].sort());
    const output = route === "sync" || route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    return output;
  } finally {await fs.destroy();}
}
function edit(input: Uint8Array, from: string, to: string) {
  const parts = readZipArchiveEntries(input), xml = decode(parts.get("word/document.xml"));
  assert.ok(xml.includes(from));
  parts.set("word/document.xml", encode(xml.replaceAll(from, to)));
  return createStoredZipArchive(Object.fromEntries(parts));
}
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;

// Fixtures omit unused stylesWithEffects, document metadata and custom XML.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-before-auto/${name}.docx`, import.meta.url)));

// Recorded LibreOffice WASM 2.7.2 direct-PDF glyphs. Existing renderer origin
// rounding is independent of automatic spacing; this is not pixel parity.
for (const route of ["sync", "command"] as const) for (const sample of cases)
it(`honors beforeAutospacing in ${sample.name} (${route})`, async () => {
  const input = await fixture(sample.name), pdf = await PdfDocument.load(await convert(input, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const glyphs = (await pdf.getPage(0).evaluateDisplayList()).glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.spans.map(span => span.text).join(""));
  let index = 0;
  for (const span of sample.spans) for (const character of span.text) {
    const glyph = glyphs[index++]!;
    assert.equal(glyph.unicode, character);
    assert.ok(Math.abs(792 - glyph.baselineY - span.y) < 0.11, `${sample.name}: ${792 - glyph.baselineY} != ${span.y}`);
  }
});

for (const sample of cases) for (const first of [false, true])
it(`exports automatic before spacing and start suppression ${sample.name}, first=${first}`, async () => {
  const input = await fixture(sample.name + (first ? "-first" : ""));
  const points = sample.name.endsWith("compat1") ? 5 : first ? 0 : 14;
  const equivalent = edit(input, 'w:beforeAutospacing="1"', `w:before="${points * 20}"`);
  const output = await convert(input, "odt", "async");
  assert.ok(Buffer.from(output).equals(await convert(equivalent, "odt", "async")), "automatic and explicit ODT spacing agree");
  const margins = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))]
    .filter(node => node.localName === "paragraph-properties").map(node => attribute(node, "margin-top"));
  assert.ok(margins.includes(`${points}pt`));
  assert.deepEqual(await convert(input, "pdf", "sync"), await convert(equivalent, "pdf", "sync"));
});

for (const compat of [0, 1]) for (const route of ["sync", "async"] as const)
it(`automatic before spacing wins over explicit twips in either order, compat=${compat} (${route})`, async () => {
  const input = await fixture(`body-1-compat${compat}`), format = route === "sync" ? "pdf" : "odt";
  const expected = await convert(input, format, route);
  for (const twips of [0, 120]) for (const first of [false, true]) {
    const attrs = ['w:beforeAutospacing="1"', `w:before="${twips}"`];
    if (first) attrs.reverse();
    assert.deepEqual(await convert(edit(input, 'w:beforeAutospacing="1"', attrs.join(" ")), format, route), expected);
  }
});

for (const kind of ["body", "cell"]) for (const compat of [0, 1])
it(`keeps absent/off automatic before spacing unchanged in ${kind}, compat=${compat}`, async () => {
  const input = await fixture(`${kind}-1-compat${compat}`);
  const absent = edit(input, 'w:beforeAutospacing="1"', 'w:before="120"');
  for (const route of ["sync", "async"] as const) {
    const format = route === "sync" ? "pdf" : "odt", expected = await convert(absent, format, route);
    for (const flag of ["0", "false", "off"])
      assert.deepEqual(await convert(edit(input, 'w:beforeAutospacing="1"', `w:beforeAutospacing="${flag}" w:before="120"`), format, route), expected);
  }
});

for (const route of ["async", "file", "command"] as const) for (const format of ["pdf", "odt"] as const)
it(`exposes automatic before spacing through ${route} (${format})`, async () => {
  const input = await fixture("cell-1-compat1");
  assert.deepEqual(await convert(input, format, route), await convert(edit(input, 'w:beforeAutospacing="1"', 'w:before="100"'), format, route));
});
  for (const failure of ["none", "cancellation", "storage", "output limit"] as const)
  it(`keeps beforeAutospacing storage bounded and publication atomic on ${failure}`, async t => {
    const input = await fixture("cell-1-compat1"), previous = encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
    let written = 0;
    t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
      assert.ok(length <= 16384); return read.call(this, position, length);
    });
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384); written += bytes.length;
      if (written > 2048) {
        await this.prepare();
        if (failure === "cancellation") controller.abort();
        if (failure === "storage") throw new Error("spacing storage failed");
      }
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
        const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
      },
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
    };
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
      else if (failure === "output limit") await assert.rejects(operation, {message: "Output byte limit exceeded"});
      else if (failure === "storage") await assert.rejects(operation, {message: "spacing storage failed"});
      else assert.equal((await operation).exitCode, 0);
      assert.ok(written > 2048);
      assert.equal(scratch.size, 0, "scratch handles released");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  });

// Minimal documents exercise the no-styles path and all OOXML on/off spellings.
for (const compatibility of [undefined, "0", "false", "off", "1", "true", "on", "empty"])
it(`reads compatibility ${compatibility} without a styles part`, async () => {
  const enabled = ["1", "true", "on", "empty"].includes(compatibility ?? "");
  const document = (automatic: boolean) => createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${["true", "on"].map((flag, index) => `<w:p><w:pPr><w:spacing ${automatic ? `w:beforeAutospacing="${flag}"` : `w:before="${enabled ? 100 : index ? 280 : 0}"`}/></w:pPr><w:r><w:t>Line ${index}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    ...(compatibility === undefined ? {} : {"word/settings.xml": encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:doNotUseHTMLParagraphAutoSpacing${compatibility === "empty" ? "" : ` w:val="${compatibility}"`}/></w:compat></w:settings>`)})
  });
  for (const route of ["sync", "async"] as const) {
    const format = route === "sync" ? "pdf" : "odt";
    assert.deepEqual(await convert(document(true), format, route), await convert(document(false), format, route));
  }
});

it("does not apply direct automatic-spacing rules to inherited styles", async () => {
  const input = await fixture("body-1-compat0"), parts = readZipArchiveEntries(edit(input, 'w:beforeAutospacing="1"', ""));
  const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:spacing w:before="120" AUTO/></w:pPr></w:style></w:styles>';
  for (const route of ["sync", "async"] as const) {
    const format = route === "sync" ? "pdf" : "odt";
    parts.set("word/styles.xml", encode(styles.replace("AUTO", 'w:beforeAutospacing="1"')));
    const actual = await convert(createStoredZipArchive(Object.fromEntries(parts)), format, route);
    parts.set("word/styles.xml", encode(styles.replace("AUTO", "")));
    assert.deepEqual(actual, await convert(createStoredZipArchive(Object.fromEntries(parts)), format, route));
  }
});
