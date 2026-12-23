import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-field-size.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, source = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = source === "odt" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const sample of reference.cases) for (const format of sample.formats) {
  it(`retains recorded page-field font sizes: ${sample.name} to ${format}`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const output = await convert(input, format);
    if (format === "docx") {
      let fields = 0;
      for (const [name, bytes] of readZipArchiveEntries(output)) {
        if (!name.startsWith("word/header") && !name.startsWith("word/footer")) continue;
        for (const field of elements(parseXml(new TextDecoder().decode(bytes)))) {
          if (field.localName !== "fldSimple") continue;
          fields++;
          assert.equal(field.attributes.find(attribute => attribute.localName === "instr")!.value.trim(), sample.field);
          const size = [...elements(field)].find(node => node.localName === "sz");
          assert.equal(Number(size?.attributes.find(attribute => attribute.localName === "val")?.value), sample.fieldSize * 2);
        }
      }
      assert.equal(fields, sample.field ? sample.pages[0]!.stories.length : 0);
      if (sample.field) return;
    }
    const pdf = PdfDocument.load(format === "pdf" ? output : await convert(output, "pdf", format));
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [index, expected] of sample.pages.entries()) {
      const page = pdf.getPage(index);
      assert.deepEqual([page.width, page.height], expected.size);
      assert.ok(page.extractText().includes(`BODY ${index + 1}`));
      const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
      const text = glyphs.map(glyph => glyph.unicode).join("");
      for (const story of expected.stories) {
        const start = text.indexOf(story.text);
        assert.ok(start >= 0, `${story.text} in ${text}`);
        assert.deepEqual(glyphs.slice(start, start + story.text.length).map(glyph => glyph.fontSize), story.sizes);
      }
    }
  });
}

it("retains field sizes with bounded storage through the command API", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  await convert(new Uint8Array(Buffer.from(reference.cases[0]!.inputBase64, "base64")), "docx");
});

for (const format of ["pdf", "docx", "rtf"]) for (const mode of ["cancel", "output-limit"]) {
  it(`preserves sized fields and existing output on ${format} ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const sample = reference.cases.find(sample => sample.field === "NUMPAGES" && sample.fieldSize === 24)!;
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    const previous = new TextEncoder().encode("previous output");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, `/input.${format}`, previous);
      await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.odt"], {
        filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
        signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
        stdout: {async write() {}}, stderr: {async write() {}}
      }));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
    } finally {await fs.destroy();}
  });
}
