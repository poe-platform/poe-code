import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-page-count/reference.json" with {type: "json"};

function check(output: Uint8Array, expected: string[][]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, expected.length);
  for (const [index, lines] of expected.entries()) {
    const stories = pdf.getPage(index).extractText().split("\n").filter(line => line.startsWith("Header ") || line.startsWith("Footer "));
    assert.deepEqual(stories.sort(), [...lines].sort());
  }
}

for (const sample of reference.cases) it(`inherits recorded section numerals for story totals: ${sample.file}`, async () => {
  const input = readFileSync(new URL(`./fixtures/docx-story-page-count/${sample.file}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.pdf"), sample.pages);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "async", "file"] as const) it(`keeps the global story total through a page range (${route})`, async () => {
  const sample = reference.cases.find(sample => sample.file === "mixed-lowerRoman-decimal.docx")!;
  const input = readFileSync(new URL(`./fixtures/docx-story-page-count/${sample.file}`, import.meta.url));
  const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2-3"}}', "/input.docx"];
  if (route === "file") {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      check(await readFuseFile(fs, "/input.pdf"), sample.pages.slice(1, 3));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    } finally {await fs.destroy();}
  } else {
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    check(files.get("/input.pdf")!, sample.pages.slice(1, 3));
    assert.deepEqual(files.get("/input.docx"), new Uint8Array(input));
  }
});

it("preserves live story fields and section numerals through ODT export", async () => {
  const sample = reference.cases.find(sample => sample.file === "section-count-qualified-lowerRoman-7.docx")!;
  const input = readFileSync(new URL(`./fixtures/docx-story-page-count/${sample.file}`, import.meta.url));
  const files = new Map([["/input.docx", new Uint8Array(input)]]);
  for (const [format, source] of [["odt", "/input.docx"], ["pdf", "/input.odt"]]) {
    const result = await runSofficeCli(["--headless", "--convert-to", format!, source!], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  check(files.get("/input.pdf")!, sample.pages);
  assert.deepEqual(files.get("/input.docx"), new Uint8Array(input));
});
