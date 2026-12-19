import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { qpdfCommands } from "../../src/commands/qpdf/index.js";

test("bundled qpdf discovers JSON stream editing without an input PDF", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    for (const [argument, phrases] of [
      ["--help", ["--help=topic", "--help=--option", "json:"]],
      ["--help=json", ["--json-stream-data", "--update-from-json"]],
      ["--help=--json-stream-data", ["none", "inline", "file", "base64"]],
      ["--help=--update-from-json", ["--update-from-json=qpdf-json-file", "Update a PDF file"]],
    ] as const) {
      const result = await shell.exec(`qpdf ${argument}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      for (const phrase of phrases) assert.ok(result.stdout.includes(phrase), result.stdout);
    }
    for (const argument of ["--help=not-a-topic", "--help=--not-an-option"]) {
      const result = await shell.exec(`qpdf ${argument}`);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("unknown help option"), result.stderr);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled qpdf exports inline base64 streams and updates a PDF from that JSON", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const pdf = PdfDocument.create();
    pdf.addPage().drawText("JSON roundtrip", { x: 10, y: 10, size: 12 });
    const input = pdf.save();
    await writeFuseFile(fs, "/input.pdf", input);
    const exported = await shell.exec("qpdf --json --json-stream-data=inline /input.pdf");
    assert.equal(exported.exitCode, 0, exported.stderr);
    assert.equal(exported.stderr, "");
    const json = JSON.parse(exported.stdout);
    const streams = Object.values(json.qpdf[1]).flatMap((object: any) => object.stream ? [object.stream] : []);
    assert.ok(streams.length > 0);
    for (const stream of streams) {
      assert.equal(typeof stream.data, "string");
      assert.equal(Buffer.from(stream.data, "base64").toString("base64"), stream.data);
      assert.equal(stream.datafile, undefined);
    }
    await writeFuseFile(fs, "/same.json", new TextEncoder().encode(exported.stdout));
    const updated = await shell.exec("qpdf --update-from-json=/same.json /input.pdf /updated.pdf");
    assert.equal(updated.exitCode, 0, updated.stderr);
    assert.equal(updated.stdout, "");
    assert.equal(updated.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/updated.pdf"));
    assert.equal(output.getPageCount(), 1);
    assert.ok(output.extractText().includes("JSON roundtrip"));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled qpdf reads a job from stdin arguments and exposes recovery help", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/job.json", new TextEncoder().encode('{"empty":"","outputFile":"/out.pdf"}'));
    const created = await shell.exec("qpdf @-", { stdin: "--job-json-file=/job.json\n--suppress-recovery\n" });
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, "");
    assert.equal(created.stderr, "");
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")).startsWith("%PDF-"));
    const pages = await shell.exec("qpdf --show-npages /out.pdf");
    assert.equal(pages.exitCode, 0, pages.stderr);
    assert.equal(pages.stdout, "0\n");
    const help = await shell.exec("qpdf --help=--suppress-recovery");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes("stream lengths"));
  } finally { await shell.dispose(); await fs.destroy(); }
});
