import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-inheritance.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const args = (format: string) => ["--headless", "--convert-to", format, "/input.odt"];
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;

for (const sample of reference.cases) {
  for (const format of sample.kind === "body" ? ["pdf", "txt:Text:UTF8"] : sample.kind === "footer" ? ["pdf", "docx", "rtf"] : ["pdf"]) {
    it(`inherits recorded ODT page numbering in ${format}: ${sample.kind}/${sample.name}`, async () => {
      const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args(format)), signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
        assert.equal(result.exitCode, 0);
        const output = await readFuseFile(fs, `/input.${format.split(":")[0]}`);
        if (format === "pdf") {
          const pdf = PdfDocument.load(output);
          assert.equal(pdf.pageCount, sample.pages.length);
          for (const [index, expected] of sample.pages.entries()) {
            const page = pdf.getPage(index);
            assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), expected.lines);
            assert.ok(Math.abs(page.width - expected.size[0]!) < 0.1);
            assert.ok(Math.abs(page.height - expected.size[1]!) < 0.1);
          }
        } else if (format === "docx") {
          const entries = readZipArchiveEntries(output);
          const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get("word/document.xml"))))];
          assert.deepEqual(nodes.filter(node => node.localName === "pgNumType").map(node => attribute(node, "fmt")), [sample.sectionFormat]);
          const footer = [...elements(parseXml(new TextDecoder().decode(entries.get("word/footer1.xml"))))];
          assert.deepEqual(footer.filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), [sample.instruction]);
        } else if (format === "rtf") {
          const rtf = new TextDecoder().decode(output);
          assert.ok(rtf.includes(`\\${sample.rtfControl}`), rtf);
          assert.ok(rtf.includes(`\\fldinst ${sample.instruction!.replaceAll("\\", "\\\\")}}`), rtf);
        } else assert.deepEqual(output, encode(sample.text!));
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      } finally {await fs.destroy();}
    });
  }
}

it("uses inherited numbering through the async map API", async () => {
  const sample = reference.cases.find(sample => sample.name === "page-style-roman")!;
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64")), files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(args("txt:Text:UTF8"), files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(sample.text!));
  assert.deepEqual(files.get("/input.odt"), input);
});

for (const format of ["docx", "rtf"]) it(`keeps explicit body overrides when exporting inherited section numbering to ${format}`, async () => {
  for (const [name, instruction] of [["page-style-roman", "PAGE"], ["page-roman-explicit-1", "PAGE \\* ARABIC"], ["page-roman-explicit-empty", "PAGE \\* ARABIC"], ["page-roman-explicit-a", "PAGE \\* alphabetic"]]) {
    const sample = reference.cases.find(sample => sample.kind === "body" && sample.name === name)!;
    const files = new Map([["/input.odt", new Uint8Array(Buffer.from(sample.inputBase64, "base64"))]]);
    const result = await runSofficeCli(args(format), files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get(`/input.${format}`)!;
    if (format === "docx") {
      const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"))))];
      assert.deepEqual(nodes.filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), Array(3).fill(instruction));
    } else assert.equal(new TextDecoder().decode(output).split(`\\fldinst ${instruction!.replaceAll("\\", "\\\\")}}`).length - 1, 3);
  }
});

it("keeps inherited page layout asynchronous in the sync API", () => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous");
  const files = new Map([["/input.odt", input], ["/input.txt", previous]]);
  const result = runSofficeCliSync(args("txt:Text (encoded):UTF8"), files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files.get("/input.txt"), previous);
  assert.deepEqual(files.get("/input.odt"), input);
});

it("uses bounded storage for inherited page formats through the file API", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const sample = reference.cases[1]!, input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(args("txt:Text:UTF8"), {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode(sample.text!));
  } finally {await fs.destroy();}
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps inherited numbering output atomic on ${mode}`, async () => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(args("pdf"), {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 5} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
