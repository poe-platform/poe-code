import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-count-inheritance.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const args = (format: string) => ["--headless", "--convert-to", format, "/input.odt"];
const attribute = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const sample of reference.cases) for (const format of sample.sectionFormat ? ["pdf", "docx", "rtf"] : ["pdf", "txt:Text:UTF8"]) {
  it(`inherits recorded ODT total-page numbering in ${format}: ${sample.name}`, async () => {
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
          assert.deepEqual(page.extractText().split("\n").filter(Boolean).sort(), expected.text.split("\n").filter(Boolean).sort());
          assert.ok(Math.abs(page.width - expected.size[0]!) < 0.1);
          assert.ok(Math.abs(page.height - expected.size[1]!) < 0.1);
        }
      } else if (format === "docx") {
        const entries = readZipArchiveEntries(output);
        const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get("word/document.xml"))))];
        const numbering = nodes.find(node => node.localName === "pgNumType");
        assert.equal(numbering ? attribute(numbering, "fmt") : "decimal", sample.sectionFormat);
        const footer = [...elements(parseXml(new TextDecoder().decode(entries.get("word/footer1.xml"))))];
        assert.deepEqual(footer.filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), [sample.instruction]);
        assert.ok(footer.filter(node => node.localName === "t").map(node => node.text).join("").includes("literal 99"));
      } else if (format === "rtf") {
        const rtf = new TextDecoder().decode(output);
        const control = new Map([["lowerRoman", "pgnlcrm"], ["upperRoman", "pgnucrm"], ["lowerLetter", "pgnlcltr"], ["upperLetter", "pgnucltr"]]).get(sample.sectionFormat!);
        if (control) assert.ok(rtf.includes(`\\${control}`), rtf);
        assert.ok(rtf.includes(`\\fldinst ${sample.instruction!.replaceAll("\\", "\\\\")}}`), rtf);
        assert.ok(rtf.includes("literal 99"));
      } else assert.deepEqual(output, encode(sample.text!));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    } finally {await fs.destroy();}
  });
}

for (const route of ["file", "async"] as const) it(`inherits total-page format through ${route} with bounded storage`, async t => {
  const sample = reference.cases.find(sample => sample.name === "body-count-style-roman")!;
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  if (route === "async") {
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(args("txt:Text:UTF8"), files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), encode(sample.text!));
    assert.deepEqual(files.get("/input.odt"), input);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await runSofficeFileCli(args("txt:Text:UTF8"), {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode(sample.text!));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
    } finally {await fs.destroy();}
  }
});

it("rejects synchronous total-page layout without publishing stale caches", () => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous TXT");
  const files = new Map([["/input.odt", input], ["/input.txt", previous]]);
  const result = runSofficeCliSync(args("txt:Text (encoded):UTF8"), files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files.get("/input.txt"), previous);
  assert.deepEqual(files.get("/input.odt"), input);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps total-page inheritance atomic on ${mode}`, async t => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel total-page layout");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (mode === "cancel") controller.abort(failure);
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(args("pdf"), {filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 5} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
