import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-adjust/reference.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, route: "command" | "file" | "async" = "command") {
  const args = ["--headless", "--convert-to", format, "/input.odt"], output = `/input.${format.split(":")[0]}`;
  if (route === "async") {
    const files = new Map([["/input.odt", input.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual([...files.keys()].sort(), ["/input.odt", output].sort());
    return files.get(output)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {}, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", output.slice(1)].sort());
    return await readFuseFile(fs, output);
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`matches recorded WASM page fields for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-page-adjust/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = PdfDocument.load(await convert(input, "pdf"));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([0, 0, page.width, page.height], expected.size);
    assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), expected.text.trim().split("\n").filter(Boolean).sort());
  }
  if (sample.txt !== undefined) assert.deepEqual(await convert(input, "txt:Text:UTF8"), new TextEncoder().encode(sample.txt));
});

for (const route of ["file", "async"] as const) it(`applies adjusted fields through the ${route} API`, async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const sample = reference.cases.find(sample => sample.file === "body-adjust-plus1.odt")!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-page-adjust/${sample.file}`, import.meta.url)));
  const pdf = PdfDocument.load(await convert(input, "pdf", route));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), sample.pages.map(page => page.text.trim()));
  assert.deepEqual(await convert(input, "txt:Text:UTF8", route), new TextEncoder().encode(sample.txt));
});

for (const format of ["pdf", "txt:Text:UTF8"]) it(`rejects synchronous adjusted ODT ${format} without replacing output`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-adjust/body-adjust-plus1.odt", import.meta.url)));
  const previous = Uint8Array.of(1, 2, 3), output = `/input.${format.split(":")[0]}`;
  const files = new Map([["/input.odt", input], [output, previous]]);
  const result = runSofficeCliSync(["--convert-to", format, "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"), result.stderr);
  assert.deepEqual(files, new Map([["/input.odt", input], [output, previous]]));
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves adjusted ODT input and previous output on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-adjust/body-adjust-plus1.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel adjusted fields"), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("formats adjusted body and table fields after pagination", async () => {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo" xmlns:table="table"';
  const field = (adjustment: number, format: string) => `<text:page-number text:page-adjust="${adjustment}" style:num-format="${format}">99</text:page-number>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:p>Roman:${field(1, "I")} Letter:${field(1, "a")}</text:p><text:p text:style-name="Break">Second</text:p><table:table><table:table-row><table:table-cell><text:p>Table:${field(-1, "i")} Zero:${field(-2, "1")} Empty:[${field(1, "A")}]</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)});
  const pdf = PdfDocument.load(await convert(input, "pdf"));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).extractText().trim(), "Roman:II Letter:b");
  assert.ok(pdf.getPage(1).extractText().includes("Table:i Zero:0 Empty:[]"), pdf.getPage(1).extractText());
});
