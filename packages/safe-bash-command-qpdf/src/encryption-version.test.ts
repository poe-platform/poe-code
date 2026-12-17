import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf 534fa9a3, qpdf/qtest/qpdf/c-r6-in.pdf; public passwords user4/owner4.
const fixture = readFileSync(new URL("./fixtures/qpdf-r6-extension8.pdf", import.meta.url));
for (const path of ["sync", "buffered", "retained"]) for (const [flag, version, encrypted, extension] of [
  ["", "1.7", true, true],
  ["--min-version=1.4", "1.7", true, true],
  ["--min-version=2.0", "2.0", true, false],
  ["--force-version=1.7.8", "1.7", true, true],
  ["--min-version=1.7.3", "1.7", true, true],
  ["--force-version=1.7", "1.7", false, false],
  ["--force-version=1.4", "1.4", false, false],
  ["--force-version=2.0", "2.0", true, false],
] as const) it(`${path}: R6 rewrite ${flag || "default"} preserves native version and security`, async () => {
  const files = new Map<string, Uint8Array>([["in.pdf", fixture]]);
  const args = ["--password=user4", ...(flag ? [flag] : []), "in.pdf", "out.pdf"];
  if (path === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", fixture);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const output = files.get("out.pdf")!;
  assert.equal(Buffer.from(output).subarray(0, 8).toString(), `%PDF-${version}`);
  const check = await runQpdfCli(["--password=user4", "--check", "out.pdf"], files);
  assert.equal(check.exitCode, 0, check.stderr);
  assert.ok(check.stdout.includes(`PDF Version: ${version}${extension ? " extension level 8" : ""}\n`), check.stdout);
  const saved = PdfDocument.load(output, { password: "user4" });
  assert.equal(saved.getPageCount(), 30);
  assert.equal(saved.extractText(), PdfDocument.load(fixture, { password: "user4" }).extractText());
  if (encrypted) {
    assert.ok(check.stdout.includes("R = 6\nP = -2052\n"));
    assert.ok(check.stdout.includes("stream encryption method: AESv3"));
    assert.equal((await runQpdfCli(["--check", "out.pdf"], files)).exitCode, 2);
    assert.equal(PdfDocument.load(output, { password: "owner4" }).getPageCount(), 30);
    // A subsequent ordinary rewrite must also preserve genuinely PDF 2.0 input.
    const again = await runQpdfCli(["--password=user4", "out.pdf", "again.pdf"], files);
    assert.equal(again.exitCode, 0, again.stderr);
    assert.equal(Buffer.from(files.get("again.pdf")!).subarray(0, 8).toString(), `%PDF-${version}`);
  } else assert.ok(check.stdout.includes("File is not encrypted"));
});
