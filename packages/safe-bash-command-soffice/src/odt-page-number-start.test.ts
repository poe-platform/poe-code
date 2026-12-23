import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-number-start.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const args = (format: string) => ["--headless", "--convert-to", format, "/input.odt"];
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
const paragraph = (name: string) => `<text:p text:style-name="${name}">Page:<text:page-number>99</text:page-number> Total:<text:page-count>99</text:page-count> Literal:99</text:p>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles><office:styles>${styles}</office:styles></office:document-styles>`)
});

for (const sample of reference.cases) for (const format of ["txt:Text:UTF8", "txt:Text (encoded):UTF8", "pdf"]) {
  it(`honors recorded ODT page starts in ${format}: ${sample.name}`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args(format)),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/input.${format === "pdf" ? "pdf" : "txt"}`);
      if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, sample.pages.length);
        for (const [index, expected] of sample.pages.entries()) {
          const page = pdf.getPage(index);
          assert.equal(page.extractText().trim(), expected.text.trim());
          assert.ok(Math.abs(page.width - expected.size[2]!) < 0.1);
          assert.ok(Math.abs(page.height - expected.size[3]!) < 0.1);
        }
      } else assert.deepEqual(output, encode(sample.expected));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    } finally {await fs.destroy();}
  });
}

it("inherits cached page starts independently of breaks and honors auto and explicit restarts", async () => {
  const input = document(["Parent", "Child", "Auto", "Reset", "Auto", "Child"].map(paragraph).join(""),
    style("Parent", 'style:page-number="5" fo:break-before="page"'),
    style("Child", "", "Parent") + style("Auto", 'style:page-number="auto"', "Child") + style("Reset", 'style:page-number="1"', "Child"));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(args("pdf"), files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 6);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))),
    [5, 5, 6, 1, 2, 5].map(number => [`Page:${number} Total:6 Literal:99`]));
  assert.deepEqual(files.get("/input.odt"), input);
});

it("uses default page starts without forcing breaks and lets auto mask the default", async () => {
  const input = document(paragraph("") + paragraph("Auto") + paragraph("Break"),
    '<style:default-style style:family="paragraph"><style:paragraph-properties style:page-number="7"/></style:default-style>',
    style("Auto", 'style:page-number="auto"') + style("Break", 'fo:break-before="page"', "Auto"));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(args("pdf"), files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))),
    [["Page:7 Total:2 Literal:99", "Page:7 Total:2 Literal:99"], ["Page:8 Total:2 Literal:99"]]);
});

it("continues the logical page sequence through automatic overflow", async () => {
  const input = document(`<text:p text:style-name="Start">${Array.from({length: 90}, () => 'Page:<text:page-number>99</text:page-number> Total:<text:page-count>99</text:page-count>').join("<text:line-break/>")}</text:p>`,
    style("Start", 'style:page-number="5"'));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(args("pdf"), files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.ok(pdf.pageCount > 1);
  for (let index = 0; index < pdf.pageCount; index++) {
    const lines = pdf.getPage(index).extractText().trim().split("\n");
    assert.ok(lines.every(line => line === `Page:${index + 5} Total:${pdf.pageCount}`), lines.join("\n"));
  }
});

it("exports page starts through the file API using bounded storage", async t => {
  const sample = reference.cases[3]!, input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(args("txt:Text:UTF8"), {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode(sample.expected));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});

it("rejects synchronous encoded ODT page layout without replacing output", () => {
  const input = new Uint8Array(Buffer.from(reference.cases[0]!.inputBase64, "base64")), previous = encode("previous TXT");
  const files = new Map([["/input.odt", input.slice()], ["/input.txt", previous]]);
  const result = runSofficeCliSync(args("txt:Text (encoded):UTF8"), files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files.get("/input.txt"), previous);
  assert.deepEqual(files.get("/input.odt"), input);
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves existing output on page-start ${mode}`, async () => {
  const input = new Uint8Array(Buffer.from(reference.cases[3]!.inputBase64, "base64")), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(args("pdf"), {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 5} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
