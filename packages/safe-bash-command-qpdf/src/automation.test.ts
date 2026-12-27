import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync, type QpdfCommandOptions } from "./index.js";

const encoder = new TextEncoder();
async function run(args: readonly string[], files = new Map<string, Uint8Array>(), stdin = "", options: QpdfCommandOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
  for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createQpdfCommand(options).execute({ command: "qpdf", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
    stdin: (async function* () { for (const byte of encoder.encode(stdin)) yield Uint8Array.of(byte); })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  const output = await readFuseFile(fs, "/out.pdf").catch(() => undefined);
  if (output) files.set("out.pdf", output);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

for (const execute of [run, runQpdfCli, runQpdfCliSync]) {
  // Recorded QPDF 12.4.3 rotations for pages initially rotated [0, 90, 0].
  for (const [rotate, rotations] of [
    [[], [0, 90, 0]],
    [["+90:1-3"], [90, 180, 90]],
    [["+90:1-3", "-90:2"], [90, 90, 90]],
    ["+90:1-3", [90, 180, 90]],
  ] as const) it(`${execute.name}: accepts job rotation ${JSON.stringify(rotate)}`, async () => {
    const doc = PdfDocument.create(); doc.addPage(); doc.addPage().setRotation(90); doc.addPage();
    const input = doc.save();
    const files = new Map([["in.pdf", input], ["job.json", encoder.encode(JSON.stringify({ inputFile: "in.pdf", outputFile: "out.pdf", rotate }))]]);
    assert.deepEqual(await execute(["--job-json-file=job.json"], files), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(PdfDocument.load(files.get("out.pdf")!).getPages().map(page => page.getRotation()), rotations);
    assert.deepEqual(files.get("in.pdf"), input);
  });
  for (const rotate of [[90], ["+90:1", 90], ["+90:1", null], ["+90:1", true], ["+90:1", {}], ["+90:1", []]]) {
    for (const existing of [false, true]) it(`${execute.name}: rejects job rotation ${JSON.stringify(rotate)} without changing output (existing=${existing})`, async () => {
      const doc = PdfDocument.create(); doc.addPage();
      const input = doc.save(), original = encoder.encode("existing output");
      const files = new Map([["in.pdf", input], ["job.json", encoder.encode(JSON.stringify({ inputFile: "in.pdf", outputFile: "out.pdf", rotate }))]]);
      if (existing) files.set("out.pdf", original);
      assert.deepEqual(await execute(["--job-json-file=job.json"], files), {
        exitCode: 2, stdout: "", stderr: "qpdf: job.json: job JSON rotate must be a string\n",
      });
      assert.deepEqual(files.get("out.pdf"), existing ? original : undefined);
      assert.deepEqual(files.get("in.pdf"), input);
    });
  }
  it(`${execute.name}: reads job JSON and lets later options override it`, async () => {
    const doc = PdfDocument.create(); doc.addPage(); doc.addPage();
    const files = new Map([["in.pdf", doc.save()], ["job.json", encoder.encode(JSON.stringify({ inputFile: "in.pdf", outputFile: "out.pdf", pages: [{ file: ".", range: "2" }], forceVersion: "1.4" }))]]);
    const result = await execute(["--job-json-file=job.json", "--force-version=1.7"], files);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    const output = PdfDocument.load(files.get("out.pdf")!);
    assert.equal(output.getPageCount(), 1);
    assert.equal(output.cos.version, "1.7");
  });
  it(`${execute.name}: provides useful topic, option, and job JSON help`, async () => {
    for (const [arg, expected] of [["--help", "--help=topic"], ["--help=usage", "@-"], ["--help=exit-status", "3"], ["--help=--suppress-recovery", "stream"], ["--job-json-help", "inputFile"]] as const) {
      const result = await execute([arg], new Map());
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes(expected), result.stdout);
      assert.equal(result.stderr, "");
    }
    assert.equal((await execute(["--help=not-a-topic"], new Map())).exitCode, 2);
  });
  for (const damage of ["none", "xref", "stream"]) it(`${execute.name}: suppresses ${damage} recovery without publishing failed output`, async () => {
    const doc = PdfDocument.create(); doc.addPage().drawText("hello", { x: 10, y: 10, size: 12 });
    let input = Buffer.from(doc.save({ objectStreams: "disable" })).toString("latin1");
    if (damage === "xref") input = input.slice(0, input.lastIndexOf("startxref")) + "startxref\n0\n%%EOF\n";
    if (damage === "stream") {
      const start = input.indexOf("/Length ") + 8;
      let end = start;
      while (input[end]! >= "0" && input[end]! <= "9") end++;
      input = input.slice(0, start) + "0".padEnd(end - start) + input.slice(end);
    }
    const files = new Map([["in.pdf", Buffer.from(input, "latin1") as Uint8Array]]);
    const result = await execute(["--suppress-recovery", "--warning-exit-0", "in.pdf", "out.pdf"], files);
    assert.equal(result.exitCode, damage === "none" ? 0 : 2, result.stderr);
    assert.equal(files.has("out.pdf"), damage === "none");
    if (damage !== "none") assert.ok(!result.stderr.includes("unrecognized argument"));
    const repaired = await execute(["in.pdf", "out.pdf"], files);
    assert.equal(repaired.exitCode, damage === "none" ? 0 : 3, repaired.stderr);
  });
  it(`${execute.name}: rejects malformed job JSON without output`, async () => {
    for (const job of ['{', '[]', '{"empty":true}', '{"unknown":""}']) {
      const files = new Map([["job.json", encoder.encode(job)]]);
      const result = await execute(["--job-json-file=job.json", "out.pdf"], files);
      assert.equal(result.exitCode, 2);
      assert.equal(files.has("out.pdf"), false);
    }
  });
}
it("reads UTF-8 argument lines from stdin, retaining spaces and CRLF", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  assert.deepEqual(await run(["@-"], new Map([["é space.pdf", doc.save()]]), "é space.pdf\r\n--show-npages\n"), { exitCode: 0, stdout: "1\n", stderr: "" });
});

for (const execute of [run, runQpdfCliSync]) {
  it(`${execute.name}: composes repeated and nested jobs and rejects cycles`, async () => {
    const files = new Map([
      ["base.json", encoder.encode('{"empty":"","outputFile":"out.pdf","forceVersion":"1.4"}')],
      ["nested.json", encoder.encode('{"jobJsonFile":"base.json","forceVersion":"1.5"}')],
      ["override.json", encoder.encode('{"forceVersion":"1.7"}')],
      ["cycle.json", encoder.encode('{"jobJsonFile":"cycle.json"}')],
    ]);
    const result = await execute(["--job-json-file=nested.json", "--job-json-file=override.json"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(PdfDocument.load(files.get("out.pdf")!).cos.version, "1.7");
    const original = files.get("out.pdf");
    const cycle = await execute(["--job-json-file=cycle.json"], files);
    assert.equal(cycle.exitCode, 2);
    assert.ok(cycle.stderr.includes("recursive job JSON"));
    assert.deepEqual(files.get("out.pdf"), original);
  });
  it(`${execute.name}: uses the same job schema for encryption and attachments`, async () => {
    const files = new Map([
      ["note.txt", encoder.encode("hello")],
      ["job.json", encoder.encode(JSON.stringify({ outputFile: "out.pdf", empty: "", addAttachment: [{ file: "note.txt", key: "note" }], encrypt: { userPassword: "user", ownerPassword: "owner", "256bit": {} } }))],
    ]);
    const result = await execute(["--job-json-file=job.json"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const inspected = await execute(["--password=user", "--list-attachments", "out.pdf"], files);
    assert.equal(inspected.exitCode, 0, inspected.stderr);
    assert.ok(inspected.stdout.includes("note ->"));
  });
  it(`${execute.name}: reports completed writes on stderr and leaves inspection unchanged`, async () => {
    const result = await execute(["--empty", "--progress", "out.pdf"], new Map());
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "qpdf: out.pdf: write progress: 100%\n" });
    assert.deepEqual(await execute(["--empty", "--progress", "--show-npages"], new Map()), { exitCode: 0, stdout: "0\n", stderr: "" });
  });
  it(`${execute.name}: applies suppress-recovery to secondary page inputs`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const text = Buffer.from(doc.save()).toString("latin1");
    const damaged = Buffer.from(text.slice(0, text.lastIndexOf("startxref")) + "startxref\n0\n%%EOF\n", "latin1");
    for (const operation of [["--pages", "in.pdf", "1", "--"], ["--collate", "--pages", "in.pdf", "1", "--"], ["--overlay", "in.pdf", "--"], ["--copy-attachments-from", "in.pdf", "--"], ["--copy-encryption=in.pdf"]]) {
      const files = new Map([["in.pdf", damaged as Uint8Array]]);
      const result = await execute(["--empty", "--suppress-recovery", ...operation, "out.pdf"], files);
      assert.equal(result.exitCode, 2, result.stderr);
      assert.equal(files.has("out.pdf"), false);
    }
  });
}
it("SDK expands argument files and reads stdin only once", async () => {
  const files = new Map<string, Uint8Array>(); let reads = 0;
  const result = await runQpdfCli(["@-"], files, async () => { reads++; files.set("-", encoder.encode("--empty\n--show-npages\n")); });
  assert.deepEqual(result, { exitCode: 0, stdout: "0\n", stderr: "" });
  assert.equal(reads, 1);
  assert.deepEqual(runQpdfCliSync(["@-"], files), result);
});
it("command bounds stdin arguments and job documents", async () => {
  await assert.rejects(run(["@-"], new Map(), "--empty\n--show-npages\n", { limits: { maxInputBytes: 10 } }), /Input byte limit/);
  await assert.rejects(run(["@-"], new Map(), "--empty\n--show-npages\n", { limits: { maxArgumentBytes: 10 } }), /Argument byte limit/);
  const files = new Map([["job.json", encoder.encode('{"empty":"","showNpages":""}')]]);
  await assert.rejects(run(["--job-json-file=job.json"], files, "", { limits: { maxInputBytes: 10 } }), /Input byte limit/);
});
