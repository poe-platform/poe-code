import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createLibreofficeCommand, createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-explicit-column-count/reference.json" with {type: "json"};

const encoder = new TextEncoder(), decoder = new TextDecoder();
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array, format: "pdf" | "odt", expected: typeof reference["6-wide"]) {
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.labels.join(""));
    for (const [index, x] of expected.x.entries()) {
      const glyph = glyphs[index * 2]!;
      // Explicit frames must agree to sub-twip precision; automatic frames retain their existing tolerance.
      assert.ok(Math.abs(glyph.matrix[4] - x) <= (expected.relativeWidths.length ? 1e-8 : 0.26), `${glyph.matrix[4]} != ${x}`);
      assert.ok(Math.abs(glyph.baselineY - 705.6) <= 0.11);
    }
    return;
  }
  const nodes = [...elements(parseXml(decoder.decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const section = nodes.find(node => node.localName === "section")!;
  assert.ok(section);
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(section, "style-name"))!;
  const columns = [...elements(style)].find(node => node.localName === "columns")!;
  assert.equal(attr(columns, "column-count"), String(expected.labels.length));
  assert.deepEqual([...elements(section)].filter(node => node.localName === "p").map(node => [...elements(node)].flatMap(element => element.content.filter(part => part.kind === "text").map(part => part.text)).join("")), expected.labels);
  if (expected.relativeWidths.length) {
    assert.deepEqual(columns.children.map(node => Number(attr(node, "rel-width")!.slice(0, -1))), expected.relativeWidths);
    assert.deepEqual(columns.children.map(node => [attr(node, "start-indent"), attr(node, "end-indent")]), expected.labels.map((_, index) => [`${index ? 3.17 : 0}mm`, `${index + 1 < expected.labels.length ? 3.17 : 0}mm`]));
  } else assert.equal(attr(columns, "column-gap"), "18pt");
}

// Unmodified inputs and compact recorded results from Matbee LibreOffice WASM 2.7.2.
// Exercise each renderer once, then check the file and command wrappers with six columns.
for (const format of ["pdf", "odt"] as const) for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) {
  if (route === "sync" && format === "odt") continue; // DOCX-to-ODT is asynchronous only.
  for (const [name, expected] of Object.entries(reference)) {
    if (route !== "sync" && route !== "bytes" && name !== "6-wide") continue;
    it(`preserves ${name} columns in ${format} through ${route}`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-explicit-column-count/${name}.docx`, import.meta.url)));
      assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
      const original = input.slice(), previous = encoder.encode("existing output"), fs = createMemoryFuseFileSystem();
      const target = `/input.${format}`, files = new Map([["/input.docx", input], [target, previous]]);
      try {
        await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, target, previous);
        const args = ["--headless", "--convert-to", format, "/input.docx"];
        let diagnostic = "";
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decoder.decode(bytes);}}};
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
          : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
        inspect(route === "sync" || route === "bytes" ? files.get(target)! : await readFuseFile(fs, target), format, expected);
        assert.deepEqual(files.get("/input.docx"), original);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", `input.${format}`]);
      } finally {await fs.destroy();}
    });
  }
}

for (const format of ["pdf", "odt"] as const) for (const failure of ["none", "input limit", "output limit", "storage", "cancel", "publication"] as const)
it(`keeps six-column ${format} storage bounded and output atomic on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-explicit-column-count/6-wide.docx", import.meta.url)));
  const original = input.slice(), previous = encoder.encode("existing output"), target = `/input.${format}`;
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  let rendered = false;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decoder.decode(bytes).includes(format === "odt" ? "<style:columns " : "%PDF-")) {
      rendered = true; await this.prepare();
      if (failure === "storage") throw new Error("column output storage failed");
      if (failure === "cancel") controller.abort();
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, target, previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = runSofficeFileCli(["--convert-to", format, "/input.docx"], {filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel" || failure === "publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(rendered);
    if (failure === "none") inspect(await readFuseFile(backing, target), format, reference["6-wide"]);
    else assert.deepEqual(await readFuseFile(backing, target), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", `input.${format}`]);
  } finally {await backing.destroy();}
});

for (const route of ["sync", "bytes"] as const) for (const count of [24, 25])
it(`validates explicit column count against usable page width (${count}, ${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A</w:t>${'<w:br w:type="column"/><w:t>A</w:t>'.repeat(count - 1)}</w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800"/><w:cols w:equalWidth="0">${'<w:col w:w="360"/>'.repeat(count)}</w:cols></w:sectPr></w:body></w:document>`)});
  const previous = encoder.encode("existing output"), original = input.slice(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, count === 24 ? 0 : 1, result.stderr);
  if (count === 24) {
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "A".repeat(count));
    for (const [index, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - 90 - index * 17.95) <= 0.11);
  } else {
    assert.ok(result.stderr.includes("total width"), result.stderr);
    assert.deepEqual(files.get("/input.pdf"), previous);
  }
  assert.deepEqual(files.get("/input.docx"), original);
});
