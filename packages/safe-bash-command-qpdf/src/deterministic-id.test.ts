import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosHexString } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const encoder = new TextEncoder();
function input(text = "original", existingId = false) {
  const document = PdfDocument.create();
  for (let page = 0; page < 3; page++) {
    document.addPage({ width: 201 + page, height: 117 })
      .drawText(`${text} page ${page + 1}`, { x: 10, y: 20, size: 12 });
  }
  if (existingId) document.cos.idArray = cosArray([cosHexString(Uint8Array.of(1, 2, 3)), cosHexString(Uint8Array.of(4, 5, 6))]);
  return document.save();
}

async function command(args: readonly string[], files: Map<string, Uint8Array>) {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    const errors: Uint8Array[] = [], output: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name.endsWith(".pdf")) files.set(name, await readFuseFile(fs, "/" + name));
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    return { ...result, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
  } finally { await fs.destroy(); }
}

function ids(bytes: Uint8Array) {
  const values = PdfDocument.load(bytes).cos.idArray?.items;
  assert.equal(values?.length, 2, "output has a document ID and revision ID");
  return values!.map(value => {
    assert.equal(value.kind, "string");
    if (value.kind !== "string") assert.fail("PDF ID must be a string");
    return Buffer.from(value.bytes).toString("hex");
  });
}

for (const execute of [command, runQpdfCli, runQpdfCliSync]) {
  it(`${execute.name}: deterministic IDs depend on output content, not invocation or filename`, async () => {
    async function rewrite(bytes: Uint8Array, name = "out.pdf", flags = ["--deterministic-id"], job = false) {
      const files = new Map([["in.pdf", bytes]]);
      if (job) files.set("job.json", encoder.encode(JSON.stringify({ inputFile: "in.pdf", outputFile: name, deterministicId: "" })));
      const result = await execute(job ? ["--job-json-file=job.json"] : ["in.pdf", ...flags, name], files);
      assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      return files.get(name)!;
    }
    const original = input();
    const first = await rewrite(original);
    assert.deepEqual(await rewrite(original), first);
    assert.deepEqual(await rewrite(original, "other.pdf"), first);
    assert.deepEqual(await rewrite(original, "job.pdf", [], true), first);
    assert.equal(ids(first)[0], ids(first)[1]);
    assert.equal(ids(first)[1]!.length, 32);
    assert.deepEqual(ids(await rewrite(first)), ids(first));
    assert.notEqual(ids(await rewrite(input("changed")))[1], ids(first)[1]);
    assert.notEqual(ids(await rewrite(original, "rotated.pdf", ["--deterministic-id", "--rotate=90:1"]))[1], ids(first)[1]);
    for (const bytes of [first, await rewrite(original, "default.pdf", [])]) {
      const pages = PdfDocument.load(bytes).getPages();
      assert.equal(pages.length, 3);
      assert.deepEqual(pages.map(page => page.getRawContentStream()), PdfDocument.load(original).getPages().map(page => page.getRawContentStream()));
      assert.deepEqual(pages.map(page => page.getMediaBox()), PdfDocument.load(original).getPages().map(page => page.getMediaBox()));
      assert.equal(PdfDocument.load(bytes).extractText(), PdfDocument.load(original).extractText());
    }
    const existing = await rewrite(input("original", true));
    assert.equal(ids(existing)[0], "010203", "preserves the original document ID");
    assert.notEqual(ids(existing)[1], "040506", "generates a content-dependent revision ID");
    assert.equal(ids(existing)[1], ids(first)[1], "prior IDs do not affect the generated ID");
  });
  it(`${execute.name}: documents deterministic IDs in option and job help`, async () => {
    const help = await execute(["--help=--deterministic-id"], new Map());
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /content/);
    assert.match((await execute(["--job-json-help"], new Map())).stdout, /deterministicId/);
  });
  for (const flags of [["--qdf"], ["--linearize"], ["--object-streams=generate"], ["--split-pages"]]) {
    it(`${execute.name}: deterministic IDs compose with ${flags[0]}`, async () => {
      const original = input();
      async function rewrite() {
        const files = new Map([["in.pdf", original]]);
        const result = await execute(["--deterministic-id", ...flags, "in.pdf", "out.pdf"], files);
        assert.equal(result.exitCode, 0, result.stderr);
        return [...files].filter(([name]) => name !== "in.pdf").map(([, bytes]) => bytes);
      }
      const first = await rewrite();
      assert.deepEqual(await rewrite(), first);
      const generated = first.map(bytes => ids(bytes)[1]);
      assert.equal(new Set(generated).size, flags[0] === "--split-pages" ? 3 : 1);
      assert.equal(first.reduce((count, bytes) => count + PdfDocument.load(bytes).getPageCount(), 0), 3);
    });
  }
}
