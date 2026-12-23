import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";
import reference from "./fixtures/docx-encoded-bullets.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", filter = "txt:Text (encoded):UTF8") {
  const args = ["--headless", "--convert-to", filter, "--outdir", "/output", "/input.docx"], original = input.slice();
  const output = `/output/input.${filter.split(":")[0]}`;
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return files.get(output)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [output.split("/").at(-1)]);
    return await readFuseFile(fs, output);
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) {
  it(`preserves recorded WASM encoded bullets for ${sample.input}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.input}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    assert.deepEqual(await convert(input, "command"), encode(sample.expected));
  });

  it(`preserves standard Text and PDF controls for ${sample.input}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.input}`, import.meta.url)));
    assert.ok(new TextDecoder().decode(await convert(input, "command", "txt:Text:UTF8")).endsWith("\nOutside list\n"));
    for (const route of ["command", "sync"] as const) {
      const pdf = PdfDocument.load(await convert(input, route, "pdf"));
      assert.equal(pdf.getPages().length, 1);
      assert.equal(pdf.extractText().trim(), sample.standardTextControl.trim());
    }
  });
}

for (const route of ["file", "async", "sync"] as const) it(`preserves encoded nested bullets through ${route}`, async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const sample = reference.cases[1]!, input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.input}`, import.meta.url)));
  assert.deepEqual(await convert(input, route), encode(sample.expected));
});

it("resolves inherited bullet levels and explicit list resets without changing ordinary text", async () => {
  const paragraph = (properties: string, text: string) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "word/document.xml": docxDocumentPrefix
      + paragraph('<w:pStyle w:val="Child"/>', "Inherited")
      + paragraph('<w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/></w:numPr>', "Outer")
      + paragraph('<w:pStyle w:val="Child"/><w:numPr><w:numId w:val="0"/></w:numPr>', "Reset")
      + paragraph("", "Outside &amp; café") + docxDocumentSuffix,
    "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:numPr><w:numId w:val="42"/><w:ilvl w:val="1"/></w:numPr></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>',
    "word/numbering.xml": '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="17"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="*"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="*"/></w:lvl></w:abstractNum><w:num w:numId="42"><w:abstractNumId w:val="17"/></w:num></w:numbering>'
  }).map(([name, value]) => [name, encode(value)])));
  assert.deepEqual(await convert(input, "command"), encode("\uFEFF        ◦ Inherited\n    • Outer\nReset\nOutside & café\n"));
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps encoded DOCX bullets atomic on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-bullets-nested.docx", import.meta.url))), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel bullet conversion");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort(failure);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});
