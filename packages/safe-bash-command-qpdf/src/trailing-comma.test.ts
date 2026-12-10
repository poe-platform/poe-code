import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const spec of ["1-z,", "1,", "1-3,5,"]) {
  for (const existing of [false, true]) it(`rejects trailing comma ${spec} without publishing output (existing=${existing})`, async () => {
    const doc = PdfDocument.create(); for (let i = 1; i <= 6; i++) doc.addPage([100 + i, 200]);
    const input = doc.save(), original = new TextEncoder().encode("existing output");
    const args = ["--empty", "--pages", "in.pdf", spec, "--", "out.pdf"];
    const diagnostic = `error at * in numeric range ${spec}*: trailing comma`;
    for (const run of [runQpdfCli, runQpdfCliSync]) {
      const files = new Map([["in.pdf", input]]);
      if (existing) files.set("out.pdf", original);
      const result = await run(args, files);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, `qpdf: ${diagnostic}\n`);
      assert.equal(result.stdout, "");
      assert.deepEqual(files.get("out.pdf"), existing ? original : undefined);
      assert.deepEqual(files.get("in.pdf"), input);
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    if (existing) await writeFuseFile(fs, "/out.pdf", original);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(errors).toString(), `qpdf: ${diagnostic}\n`);
    if (existing) assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    else await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

it("preserves a valid page range without a trailing comma", async () => {
  const doc = PdfDocument.create(); for (let i = 1; i <= 6; i++) doc.addPage([100 + i, 200]);
  const input = doc.save();
  const args = ["--empty", "--pages", "in.pdf", "1-z", "--", "out.pdf"];
  for (const run of [runQpdfCli, runQpdfCliSync]) {
    const files = new Map([["in.pdf", input]]);
    assert.equal((await run(args, files)).exitCode, 0);
    assert.deepEqual(PdfDocument.load(files.get("out.pdf")!).getPages().map(page => page.getSize().width), [101, 102, 103, 104, 105, 106]);
  }
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() { assert.fail("unexpected stderr"); } } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).getPages().map(page => page.getSize().width), [101, 102, 103, 104, 105, 106]);
});
